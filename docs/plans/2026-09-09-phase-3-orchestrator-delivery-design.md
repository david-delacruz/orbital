# Phase 3 — Orchestrator and Delivery Design

## Purpose
Turn the standalone `orbit-workloads` investigations (Phase 2) into a scheduled, observable system: a scheduler that fans out across orbits, correlates/dedups the resulting verdicts, bounds each run's cost and duration, and delivers verdicts to Slack and a generic webhook.

## Users
Internal team — this is the runtime backbone the eventual control-room UI (Phase 4) and any on-call engineer watching Slack will depend on. No end-user-facing surface is built in this phase.

## Success Criteria (plan_v1.md Phase 3 accept lines, verbatim)
- One run over the planted incidents yields one verdict per incident (no duplicates) delivered to a fake Slack endpoint.
- A run whose budget is exhausted ends with an `Inconclusive` verdict, not a crash.
- Cost per run is reported in the Prometheus exporter.

## Constraints
- TypeScript/Node 22/pnpm workspaces/vitest, no Nx.
- No new runtime dependency without a `docs/decisions/` entry naming the rejected alternative. Delivery (Slack incoming-webhook + generic webhook) is plain `fetch` POST — no new dependency expected.
- Every verdict — including an `Inconclusive` one — is appended through the existing hash-chained evidence log (`appendVerdict`) before delivery. The orchestrator never writes to the log directly or bypasses `VerdictSchema`.
- Agents stay read-only; the orchestrator adds no new cluster-facing tools, so `TrustedToolRegistry`/RBAC are untouched.
- `../ai-craft`, `../shield`, `../pulse` remain read-only.
- Reuse `packages/core`'s existing `BudgetGate`, `ContextGate`, and `createRunObserver`/`PrometheusExporter` (all built in Phase 0/1, currently unwired into any run loop) rather than building new cost/context tracking.

## Out of Scope
- `packages/server` (HTTP API) and `packages/ui` (control room) — Phase 4.
- Helm chart / `values.yaml` delivery config — Phase 4.
- A second orbit (network/identity/posture) — plan_v1.md's own "Out of scope for v1" list; `orbit-workloads` is the only orbit through v1, but the orchestrator's fan-out interface is written generically so a second orbit is a pure addition later, not a rewrite.
- A real Slack workspace or a real webhook receiver — the exit gate uses a deterministic fake Slack HTTP stub (same pattern as Phase 2's model stubs); real delivery just needs a webhook URL passed as config.
- A literal iteration/loop-count stuck-loop detector — investigations are fixed, non-iterative tool-call sequences (Phase 2), so there's no loop to detect. A per-investigation wall-clock timeout satisfies the same safety intent (**user decision**).
- An HTTP trigger endpoint for on-demand runs — `packages/server` doesn't exist yet. On-demand triggering is an exported `triggerRun()` function a future server/CLI calls directly (**user decision**).
- Extracting Phase 2's duplicated Verdict-assembly logic across the 4 investigations — deferred again; not touched by this phase's own file surface.
- Giving `findSubjectPod()` a production-real correlation signal — still eval-only; unrelated to this phase's dedup logic (which operates on already-constructed Verdicts, not raw pod matching).

## Approach Chosen
New `packages/orchestrator` package (per `orbital/CLAUDE.md`'s own layout table: "fan-out, correlation, verdict writer, Slack/webhook delivery"). Rejected alternative: folding this logic into `orbit-workloads` — rejected because the layout table explicitly separates orbit logic (read-only cluster investigation) from orchestration (scheduling/delivery/cost control), and a second orbit must plug into the same orchestrator without orbit-workloads growing scheduling responsibilities it shouldn't own.

## Architecture
```
packages/orchestrator/src/
  orbit-registry.ts   — { kind, runInvestigation(kind, ctx) } per orbit; today: only orbit-workloads
  run.ts              — one scheduled/on-demand run: fan out, gate, dedup, deliver
  scheduler.ts         — setInterval loop + exported triggerRun() for on-demand
  correlation.ts       — dedup verdicts about the same subject within one run
  delivery/
    slack.ts           — POST to a Slack incoming-webhook URL, verdict as text + UI link
    webhook.ts          — POST verdict JSON to a generic configured URL
    fake-slack-stub.ts  — deterministic local HTTP server for the exit gate (Phase 2 stub pattern)
```
`run.ts` is the core: for each `(orbit, investigationKind)` pair, it wraps `runInvestigation()` with a per-investigation wall-clock timeout, feeds each model call's `Usage` into a per-run `BudgetGate` and a per-investigation `ContextGate`, and on any gate halt or timeout constructs a minimal valid `Verdict` with `status: 'Inconclusive'` instead of letting the run crash — `VerdictStatusSchema` already has `'Inconclusive'` as a value (built in Phase 1, unused until now). Every verdict, successful or inconclusive, goes through `appendVerdict()` before `correlation.ts` dedups and `delivery/` sends it out. `run.ts` finishes by reading the run's `PrometheusExporter`/cost totals and exposing them on the run result.

## Components
- **orbit-registry.ts**: a typed list orbits register into (`{kind: 'workloads', investigationKinds: ALL_INVESTIGATION_KINDS, runInvestigation}`), so fan-out iterates orbits generically instead of hardcoding `orbit-workloads` imports throughout `run.ts`.
- **BudgetGate (per run)**: one instance shared across every investigation in a run; `check()` before each investigation call decides whether to proceed or abort-as-inconclusive.
- **ContextGate (per agent/investigation)**: a fresh instance per investigation, matching plan_v1.md's "context gate per agent" wording — each investigation's own model calls (triage + verdict-authoring) feed it independently.
- **Wall-clock timeout (per investigation)**: `Promise.race` against a configurable max duration; on timeout, treated identically to a gate halt.
- **correlation.ts**: subject key = `{investigationKind, affectedAsset}` (namespace/pod/etc. from the constructed `Verdict.affectedAsset`); window = one run (the planted-incident exit gate only needs same-run dedup — a real production cross-run window is a config knob but a single run's scope is enough to prove the accept line "no duplicates").
- **delivery/slack.ts + webhook.ts**: pure `fetch` POST, config passed as options (webhook URL / Slack URL), no SDK dependency.
- **scheduler.ts**: `setInterval(triggerRun, intervalMs)` plus the exported `triggerRun()` itself is what's actually tested (interval wiring is a thin, untested-by-necessity wrapper — proven by direct invocation, same as Phase 2's investigations proved their logic without a live cron).

## Data Flow
Trigger (interval tick or `triggerRun()` call) → for each registered orbit, for each investigation kind → `run.ts` checks the shared `BudgetGate`; if halted, builds an `Inconclusive` `Verdict` and skips straight to append/dedup/deliver → otherwise runs the investigation under a fresh `ContextGate` + wall-clock race → investigation returns a `Verdict` (Phase 2's existing `appendVerdict` call happens *inside* the investigation already — confirmed from Phase 2's investigation files) → `run.ts` reads the returned `Verdict` for correlation, not for re-appending → `correlation.ts` drops duplicates by subject key → surviving verdicts go to `delivery/slack.ts` and `delivery/webhook.ts` → run result (verdicts delivered, cost, any inconclusive count) is returned to the caller (test/exit-gate or future server).

**Important existing-code check needed at PLAN time, not assumed here:** Phase 2's investigations already call `appendVerdict()` themselves before returning. The planner must confirm this exactly (re-read `packages/orbit-workloads/src/investigations/*.ts`) so `run.ts` doesn't double-append. If an investigation throws instead of returning (tool failure via `dispatchAndParse`, gate halt, timeout), `run.ts` — not the investigation — is responsible for constructing and appending the `Inconclusive` verdict, since the investigation never reached its own `appendVerdict()` call in that path.

## Error Handling
- Gate halt (budget or context) → `Inconclusive` verdict, run continues to the next investigation (one bad/expensive investigation must not abort the whole run — matches "ends with an Inconclusive verdict, not a crash").
- Wall-clock timeout → same `Inconclusive` path.
- Investigation throws (K8s tool error via `dispatchAndParse`, malformed model response) → same `Inconclusive` path; the underlying error is logged, not swallowed silently (matches Phase 2's REM-FIX precedent of never letting failures flow through as fake success).
- Delivery failure (Slack/webhook unreachable) → does not un-append or retry-forever; logged, and the run result records which deliveries failed, since the verdict's durability lives in the evidence log, not in delivery succeeding.
- Duplicate verdicts within a run → dropped by `correlation.ts` before delivery, never appended twice (the evidence log itself has no dedup — this is the orchestrator's job).

## Testing Strategy
- Unit tests per module (`correlation.spec.ts`, `run.spec.ts` with fake orbits/fast gates, `delivery/*.spec.ts` against a local HTTP stub).
- Real exit-gate integration run against the same `kind` cluster + planted incidents from Phase 2's `evals/`, using deterministic stub model servers (same pattern) and a fake Slack HTTP endpoint (new, orchestrator-owned stub) to prove: one verdict per incident delivered exactly once, a forced low-budget run ends every remaining investigation `Inconclusive` instead of crashing, and the run's Prometheus `/metrics` endpoint reports a nonzero cost figure for the run.

## Observability
- Cost per run: `createRunObserver()`'s `PrometheusExporter`, already built — `run.ts` scrapes/reads its counters at run end for the accept line ("cost per run is reported in the Prometheus exporter").
- Logging: investigation failures and delivery failures are logged (not swallowed), matching Phase 2's REM-FIX precedent.

## Questions Resolved
- Q: Given investigations don't loop, how should the "stuck-loop analyzer" requirement be satisfied?
  A: Per-investigation wall-clock timeout, treated identically to a budget/context gate halt (user decision).
- Q: How should the "on-demand trigger" work without `packages/server` existing yet?
  A: An exported `triggerRun()` function, proven by direct invocation in the exit gate; no HTTP endpoint this phase (user decision).
