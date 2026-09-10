# Phase 3 — Orchestrator and Delivery Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task using TDD.
> **Design:** See `docs/plans/2026-09-09-phase-3-orchestrator-delivery-design.md` for the full
> approved specification (purpose, architecture, components, data flow, error handling, testing
> strategy). This plan implements that design directly — it does not re-derive it.
> **Intent contract:** `plan_v1.md`, Phase 3 section (lines 55–57), reproduced verbatim in
> Requirements Snapshot below.

**Goal:** Build `packages/orchestrator` — a scheduler that fans out to the workloads orbit's 4
investigations, bounds cost/context per run, tolerates gate-halts/timeouts/failures without
crashing (`Inconclusive` verdicts), dedups verdicts about the same subject, and delivers surviving
verdicts to Slack and a generic webhook — proven against a real `kind` cluster with Phase 2's
planted incidents.

**Architecture:** One new package, `packages/orchestrator`, wiring together only already-built
`packages/core` primitives (`BudgetGate`, `ContextGate`, `createRunObserver`/`PrometheusExporter`,
`appendVerdict`) and already-built `packages/orbit-workloads` primitives (`runInvestigation`,
`ALL_INVESTIGATION_KINDS`, `createTriageClient`, `createWorkloadsTrustedRegistry`). No investigation
file, no `packages/core` file, and no `TrustedToolRegistry`/RBAC surface is modified. Delivery uses
Node 22's global `fetch` — no new dependency.

**Tech Stack:** TypeScript, Node 22, pnpm workspace package, vitest, tsup (same template as
`packages/orbit-workloads`).

**Prerequisites:** Phase 0 (core scaffold), Phase 1 (Verdict/evidence chain), Phase 2 (workloads
orbit: 4 investigations, `evals/` harness) — all closed per `progress.md`'s
"PHASE 2 COMPLETE AND INDEPENDENTLY VERIFIED" entry (2026-09-09).

**Durable Decisions (apply across all phases below):**

1. **Investigations already self-append; `run.ts` never re-appends a successfully-returned
   `Verdict`.** Confirmed by direct inspection (this plan's own Codebase Reality Check) of all 4
   investigation files: each ends with `await appendVerdict(ctx.store, verdict); return verdict;`
   before returning. `run.ts` only constructs and appends a verdict itself on the
   gate-halt / timeout / throw paths, using `status: 'Inconclusive'`.
2. **Usage/gate wiring happens via an `LLMClient`-wrapping decorator (`instrumentClient()`),
   injected into `InvestigationContext.triageClient`/`.verdictClient` by `run.ts` before calling
   `runInvestigation()`.** No investigation file is touched. This is necessary because
   `ChatResponse.usage` is consumed entirely inside the investigation function and never exposed to
   the caller — verified safe because `createOpenAI()` and `createModelRouter()` both return plain
   object literals (own-enumerable `provider`/`auth`/`model`/`with`/`chat`/`stream`/`cacheControl`
   properties, not class-prototype methods), so wrapping with `{...client, chat: ...}` is a correct,
   safe decorator, not a fragile prototype-spread hazard.
3. **One `BudgetGate` per run** (shared across all 4 investigations); **one fresh `ContextGate` per
   investigation**; **one `RunSession` per instrumented client per investigation**, all sharing one
   `runId` string and one `EventBus` (from one `createRunObserver()` call per run), so
   `PrometheusExporter` aggregates the whole run under one correlated set of events regardless of
   which of the two model tiers (local triage vs BYO verdict) made a given call.
4. **`ContextGate` halts are surfaced as a thrown `ContextGateHaltError`** from inside
   `instrumentClient`'s wrapped `chat()`, before the call is forwarded — the investigation's own
   unguarded `await ctx.verdictClient.chat(...)` propagates it up, landing in `run.ts`'s existing
   "investigation throws" `Inconclusive` path. This reuses one error-handling path for both
   "investigation threw for a real reason" and "investigation was halted by the context gate" —
   matching the design's stated intent ("on any gate halt or timeout ... instead of letting the run
   crash") without a second, parallel gate-specific code path in `run.ts`.
5. **`BudgetGate` is checked once per investigation, before the investigation starts** (not
   mid-investigation) — matching the design's literal data-flow description. A halted budget check
   skips `runInvestigation()` entirely for that kind and appends an `Inconclusive` verdict directly.
6. **`orbit-registry.ts` is a minimal, concretely-typed single-entry registration for
   `orbit-workloads`, not a generic plugin interface** — a second orbit does not exist yet, and
   building generic polymorphism for a system with exactly one implementation is speculative
   (YAGNI). The file/module boundary from the design is honored so a second orbit is additive later,
   but the type is not artificially generalized today. See Differences From Agreement.
7. **A timed-out investigation is not cancellable** (`LLMClient.chat()` has no `AbortSignal` in its
   contract — verified from `@ai-craft/agent-llm`'s `ChatRequest` type) and keeps running after
   `run.ts` already substituted an `Inconclusive` verdict and moved on. If it later succeeds, it
   still calls its own `appendVerdict()` (a legitimate, valid log entry) but that verdict is never
   delivered by this run (already returned). This is a known, accepted, documented trade-off — see
   Risks — not a double-append bug (each append is independently valid; delivery just never sees the
   late one). `raceWithTimeout()` MUST `.catch()` the losing promise itself to prevent an unhandled
   promise rejection from crashing the Node 22 process — the exact defensive pattern already used by
   `packages/core/src/prometheus-sink.ts`'s own `this.ready.catch(...)`.
8. **`instrumentClient()` computes a real per-call cost and emits it via `RunSession.emit()`, not
   `RunSession.complete()`.** Confirmed by reading `@ai-craft/agent-observer`'s published
   `dist/core/run-session.js`: `.complete(latency_ms, usage)` calls
   `this.emit({event_type:'run_complete', latency_ms, usage})` — it has no `cost_usd` parameter and
   can never populate one. `.emit()` is public and accepts
   `Omit<AgentRunEvent, 'run_id'|'turn'|'ts'|'provider'|'model'>`, which includes `cost_usd`. Every
   chat() call therefore computes `computeCost(client.provider, client.model.id,
   resp.usage.inputTokens, resp.usage.outputTokens) ?? 0` (also confirmed exported from
   `@ai-craft/agent-observer`'s `dist/costs.d.ts`/`index.d.ts`) and passes it straight into
   `session.emit({event_type:'run_complete', latency_ms, usage, cost_usd})`. `computeCost()` returns
   `null` for any `provider/model` key not present in its `PRICE_MAP`/`CORTEX_PRICE_MAP`/
   runtime-`registerPrices()`-registered prices (confirmed by reading `dist/costs.js`) — coalesced to
   `0`, matching this codebase's existing "report zero for an unpriced model, don't throw" posture
   (same shape as `BudgetGate`'s own unknown-model fallback in `packages/core/src/budget.ts`).
9. **`run.ts` has exactly one `await appendVerdict(...)` call site**, not one per failure branch. The
   budget-halt branch and the investigation-catch branch each only *build* an `Inconclusive` `Verdict`
   object (assigning to a shared per-iteration variable); the actual `appendVerdict()` call happens
   once, after the branching, inside the same loop iteration. This does not change the double-append-
   safety design (investigations still self-append; `run.ts` still only ever appends `Inconclusive`
   verdicts) — it only consolidates the source-text call site so the file's own literal
   `await appendVerdict` count matches this plan's Acceptance Checks assertion exactly.

---

## Human Layer

### Executive Summary
- Add `packages/orchestrator` (currently a README-only stub) with `run.ts` as the core: fan out
  over `ALL_INVESTIGATION_KINDS`, gate cost/context, tolerate failure as `Inconclusive`, dedup, and
  deliver to Slack + a generic webhook.
- Reuses every reusable piece from Phase 0–2 (`BudgetGate`, `ContextGate`, `createRunObserver`,
  `appendVerdict`, `runInvestigation`, `createWorkloadsTrustedRegistry`) — nothing in
  `packages/core` or `packages/orbit-workloads` is modified.
- The one genuinely tricky wiring problem the design flagged — "does `run.ts` need to append
  successful verdicts itself?" — is answered definitively by inspection: no, investigations already
  do it; `run.ts` only appends `Inconclusive` verdicts on gate-halt/timeout/throw.
- Exit gate proves all 3 `plan_v1.md` accept lines against a real `kind` cluster, reusing Phase 2's
  planted incidents/fixtures, plus a new orchestrator-owned fake Slack HTTP stub.

### What I Verified vs What Still Needs Confirmation
- **Confident because:** read all 4 investigation files (`crash-loop-new-image.ts`,
  `privileged-pod-appeared.ts`, `unusual-egress-from-events.ts`,
  `service-account-cluster-admin.ts`) and confirmed each calls `appendVerdict()` itself before
  returning; read `run-investigation.ts`, `verdict-log.ts`, `budget.ts`, `context-gate.ts`,
  `run-observer.ts`, `prometheus-sink.ts`, `schedule.ts`, `verdict.ts`
  (`VerdictStatusSchema` already includes `'Inconclusive'`), `model-tier.ts`,
  `packages/core/src/tools/registry.ts` (`ToolRegistry`'s constructor defaults `handlers` to `[]`,
  so `new ToolRegistry()` is a real, valid, zero-handler instance — not a fake), the
  `@ai-craft/agent-llm` and `@ai-craft/agent-observer` published type definitions (`LLMClient`,
  `ChatResponse.usage`, `RunSession.complete()`/`.emit()`, `AgentRunEvent`, `computeCost()`,
  `registerPrices()`, `PRICE_MAP`), the actual `RunSession.complete()`/`.emit()` and `computeCost()`
  *implementations* (`dist/core/run-session.js`, `dist/costs.js` — not just the `.d.ts` signatures;
  this is what surfaced and fixed the `.complete()`-has-no-cost-parameter bug this revision corrects),
  and the actual `createOpenAI()`/`createModelRouter()` implementations (both return plain object
  literals, confirmed safe to spread-wrap). Read Phase 2's exit-gate integration spec and both
  stub-server files as the direct template for Phase 3's own exit gate.
- **Still needs confirmation:** none — this plan has no items requiring user sign-off before BUILD
  starts (all ambiguity the design flagged was resolved by code inspection).
- **Key risks:** BudgetGate uses one model's rate for both model tiers' recorded usage (inherited
  limitation of reused code, not rebuilt this phase); a timed-out-but-later-successful investigation
  produces a real verdict that is appended but never delivered by that run (see Durable Decision 7);
  `PrometheusExporter` is constructed fresh (and never closed) on every `triggerRun()` call, which
  leaks one bound HTTP listener per tick under `scheduler.ts`'s `setInterval` in a long-running
  process (see Risks table — documented as an accepted Phase 3 scope limitation, not fixed this
  phase).

### Request Summary
Plan Phase 3 of `plan_v1.md` ("Orchestrator and delivery") only: scheduler, fan-out, correlation,
budget/context gating, `Inconclusive`-on-failure, Slack + webhook delivery, proven against a real
`kind` cluster.

### Requirements Snapshot
`plan_v1.md` Phase 3, verbatim:
> Scheduler (interval + on-demand trigger), fan-out to orbits, correlation window, dedup of
> verdicts about the same subject, delivery to Slack and a generic webhook with the verdict
> rendered as text and a link to the UI. Budget gate per run; context gate per agent; stuck-loop
> analyzer aborts a run and writes a partial verdict marked `inconclusive`.

**Accept lines (verbatim):**
1. One run over the planted incidents yields one verdict per incident (no duplicates) delivered to
   a fake Slack endpoint.
2. A run whose budget is exhausted ends with an `inconclusive` verdict, not a crash.
3. Cost per run is reported in the Prometheus exporter.

### Constraints Snapshot
- TypeScript/Node 22/pnpm workspaces/vitest, no Nx.
- Runtime deps from the project's own registry: exactly `@ai-craft/agent-llm` and
  `@ai-craft/agent-observer` (project-wide). `packages/orchestrator` adds both directly:
  `@ai-craft/agent-llm` (needed for `LLMClient`/`Usage`/`createOpenAI` types in the exit gate and
  `instrument-client.ts`) and `@ai-craft/agent-observer` (needed for `RunSession`/`EventBus`/
  `computeCost` in `instrument-client.ts` — `packages/core/src/index.ts` only re-exports
  `createRunObserver`/`PrometheusExporter`, not `RunSession`/`EventBus`, so those must be imported
  directly from `@ai-craft/agent-observer`, not through `@orbital/core`'s barrel) — same "used
  directly, must be a direct dependency" treatment Phase 2 already applied to `orbit-workloads`/
  `evals` for `@ai-craft/agent-llm`. `evals/` similarly adds `@ai-craft/agent-observer` directly
  (needed for `registerPrices` in the Phase 3 exit gate). Both packages already depend
  transitively on `@ai-craft/agent-observer` via `@orbital/core`; this only makes each package's
  own direct, already-approved-project-wide use of it explicit in its own `package.json` — not a
  new dependency requiring a `docs/decisions/` entry (see below).
- No new dependency needed → **no new `docs/decisions/` entry required this phase** (delivery is
  plain `fetch`; everything else is an already-approved dependency used directly, matching the
  established "same lib, additional package, no new ADR" precedent from Phase 2's
  `docs/decisions/0001-runtime-and-reuse.md` §13/`0002-zod-schema-validation.md` addendum
  treatment).
- Every verdict — success or `Inconclusive` — goes through the real `appendVerdict()`; never a
  hand-rolled write; never bypasses `VerdictSchema`.
- `../ai-craft`, `../shield`, `../pulse` untouched.
- No new K8s tools/agent capabilities; `TrustedToolRegistry`/RBAC surface unchanged; Phase 2's
  existing denylist test still covers `orbit-workloads`, no new one needed for this phase.
- Reuse `BudgetGate`/`ContextGate`/`createRunObserver`/`PrometheusExporter` as-is; do not modify
  `packages/core`.
- No `packages/orbit-workloads` investigation file is modified.

### In Scope
- New `packages/orchestrator` package: `orbit-registry.ts`, `instrument-client.ts`, `correlation.ts`,
  `delivery/slack.ts`, `delivery/webhook.ts`, `delivery/fake-slack-stub.ts`, `run.ts`,
  `scheduler.ts`, `index.ts`, plus one spec file per module.
- Real `kind`-cluster exit gate (new file in `evals/`) proving all 3 accept lines, reusing Phase 2's
  planted incidents, fixtures, and `local-triage-stub`/`byo-verdict-stub`.
- `docs/plans/...-plan.md` (this file), `progress.md` update on completion.

### Out Of Scope
- `packages/server` (HTTP API) and `packages/ui` — Phase 4.
- Helm chart / `values.yaml` — Phase 4.
- A second orbit — plan_v1.md's own "Out of scope for v1" list.
- A real Slack workspace or real webhook receiver — exit gate uses a deterministic fake Slack HTTP
  stub; real delivery only needs a webhook URL passed as config.
- A literal iteration/loop-count stuck-loop detector — user decision: per-investigation wall-clock
  timeout instead.
- An HTTP trigger endpoint — user decision: exported `triggerRun()` function only.
- Extracting the 4 investigations' duplicated Verdict-assembly logic — deferred, not this phase's
  file surface.
- Any change to `packages/core` or `packages/orbit-workloads` source files (investigations, tools,
  policy, registry).

### Planning Mode
- Plan mode: `execution_plan`
- Verification rigor: `standard`

**Rationale for `standard` (not `critical_path`):** this phase has no money movement, no auth
surface, no data migration, and no distributed/multi-process concurrency (a single Node process's
in-memory async fan-out, not a state machine coordinating external actors). It does touch a
cost-control gate and delivery to external systems, which is why the plan still includes an explicit
append-once regression test and dedicated gate-halt/timeout/throw scenario tests as first-class
Acceptance Checks — but that is proportionate `standard`-rigor unit+integration coverage, not the
formal behavior-contract/provable-properties treatment `critical_path` requires for genuinely
irreversible or adversarial-input-bearing logic.

### Open Decisions
- None.

### Differences From Agreement
- The design document's Data Flow section flagged the append-once question as something "the
  planner must confirm... at PLAN time, not assumed" without stating the exact mechanism for wiring
  model-call `Usage` into `BudgetGate`/`ContextGate` (since investigations own their model calls
  internally). This plan resolves both: (1) confirmed no investigation needs `run.ts` to re-append a
  successful verdict; (2) introduces `instrumentClient()`, an `LLMClient`-wrapping decorator `run.ts`
  injects into `InvestigationContext` before calling `runInvestigation()` — not present in the design
  file's literal component list, but required to satisfy the design's own stated behavior ("feeds
  each model call's Usage into a per-run BudgetGate and a per-investigation ContextGate") without
  modifying any investigation file.
- `orbit-registry.ts` is a minimal, concretely-typed single-entry constant
  (`WORKLOADS_ORBIT = { kind: 'workloads', investigationKinds: ALL_INVESTIGATION_KINDS }`), not a
  generic `OrbitDefinition<TCtx>` plugin interface. The design's architecture diagram named the file
  as `{ kind, runInvestigation(kind, ctx) } per orbit`; this plan keeps the file/module boundary but
  defers actual polymorphism until a second orbit exists, to avoid untestable, unused generic
  surface area (YAGNI). `run.ts` imports `runInvestigation`/`InvestigationContext` from
  `@orbital/orbit-workloads` directly and iterates `WORKLOADS_ORBIT.investigationKinds`.
- (This revision) `instrumentClient()` emits `run_complete` via `RunSession.emit()` carrying a real
  `computeCost()`-derived `cost_usd`, not via `RunSession.complete()` (which cannot carry cost) — see
  Fresh Review Resolution, Finding 1.
- (This revision) `run.ts`'s two Inconclusive-verdict failure branches (budget-halt, catch) now
  share one `await appendVerdict(...)` call site instead of one each — see Fresh Review Resolution,
  Finding 2.
- Phase 3's exit gate lives in `evals/src/exit-gate-phase3.integration.spec.ts` (new file), not
  inside `packages/orchestrator` itself — following the same convention Phase 2 already established
  (`evals/` is the cross-package integration-exit-gate home; it already has the fixtures, stub
  servers, and `kind`-cluster wiring this exit gate needs to reuse). `evals/package.json` gains one
  new workspace dependency, `@orbital/orchestrator`, plus a direct (previously transitive-only)
  `@ai-craft/agent-observer` dependency needed for `registerPrices` (see Constraints Snapshot);
  `evals/vitest.integration.config.ts`'s
  `include` array gains one new entry. Phase 2's own exit-gate spec/config content is otherwise
  untouched.

### Recommended Defaults
- Default `investigationTimeoutMs`: 120000 (2 minutes) — generous enough not to spuriously trip
  against a real (non-stub) model endpoint, short enough that a genuinely stuck call doesn't block a
  scheduled run indefinitely. Overridable via `RunConfig`.
- Default `maxUsdPerRun`: `Infinity` (unbounded) unless explicitly configured — matches
  `BudgetGate`'s own existing default (`opts.maxUsd ?? Infinity`), so a caller who wants a budget
  must opt in explicitly, same posture as the rest of this codebase's fail-open-only-when-explicit
  pattern for non-security gates.

---

## Execution Contract Layer

### Codebase Reality Check
- **Verified files / surfaces:**
  `packages/orbit-workloads/src/investigations/{crash-loop-new-image,privileged-pod-appeared,unusual-egress-from-events,service-account-cluster-admin}.ts`
  (all 4 call `appendVerdict()` before returning — grep-confirmed, not just read once);
  `packages/orbit-workloads/src/investigations/types.ts` (`InvestigationContext` shape, doc-comment
  already states the self-append contract); `packages/orbit-workloads/src/run-investigation.ts`
  (dispatcher, Phase-3-entrypoint doc comment already present); `packages/orbit-workloads/src/schedule.ts`
  (`ALL_INVESTIGATION_KINDS`, explicit "STUB — real interval/on-demand scheduling is Phase 3's job"
  comment); `packages/orbit-workloads/src/model-tier/model-tier.ts` (`createTriageClient` wraps
  `createModelRouter`); `packages/core/src/verdict/verdict.ts` (`VerdictStatusSchema` already has
  `'Inconclusive'`; `AffectedAssetSchema`; `OrbitSchema` already includes `'Orchestrator'` — Phase 1
  anticipated this phase's own timeline entries); `packages/core/src/verdict/{evidence,checked,
  recommendation,timeline-entry}.ts` (exact field shapes needed to construct a schema-valid
  `Inconclusive` verdict); `packages/core/src/verdict/verdict-log.ts` (`appendVerdict`/
  `parseVerdictFromEntry`, `VerdictSchema.parse` runs again inside `appendVerdict` — fail-closed);
  `packages/core/src/audit-log/{types,jsonl-store}.ts` (`AuditStore`/`JsonlAuditStore` construction
  and `verifyChain()` contract, same as the Phase 2 exit gate uses); `packages/core/src/budget.ts`,
  `packages/core/src/context-gate.ts` (both currently unwired into any run loop, confirmed — no
  caller anywhere yet); `packages/core/src/run-observer.ts`, `packages/core/src/prometheus-sink.ts`
  (`createRunObserver()`, `PrometheusExporter.port`/`.ready`/`/metrics` text format,
  `run_complete`/`error` event handling); `packages/core/src/index.ts`,
  `packages/orbit-workloads/src/index.ts` (exact public barrel exports available to Phase 3);
  `@ai-craft/agent-llm`'s published `dist/client.d.ts` (`LLMClient`, `Usage`, `ChatResponse` — no
  `AbortSignal` anywhere in `ChatRequest`, confirming timed-out calls are not cancellable) and
  `dist/openai.js`'s real `createOpenAI()` body (confirmed plain-object-literal return, not a class
  instance — the exact fact that makes `instrumentClient`'s spread-wrap decorator safe);
  `@orbital/core`'s `model-router.ts` (`createModelRouter()`, also a plain-object-literal return);
  `@ai-craft/agent-observer`'s published `dist/core/{run-session,event-bus,types}.d.ts` AND their
  compiled `.js` implementations (`RunSession(bus, provider, model, {runId?})`,
  `.complete(latency_ms, usage?)` — confirmed via `run-session.js` that this never sets `cost_usd`,
  `.emit(partial)` — confirmed public and accepting `cost_usd` via `Omit<AgentRunEvent,...>`,
  `.error(err)`, `EventBus.register/.publish`, `AgentRunEvent`/`AgentUsage` shapes — different field
  names from `@ai-craft/agent-llm`'s `Usage`, confirming a mapping function is needed);
  `@ai-craft/agent-observer`'s `dist/costs.d.ts`/`dist/costs.js`/`dist/index.d.ts`
  (`computeCost(provider, model, inputTokens, outputTokens, opts?)` — publicly exported, returns
  `null` for any `provider/model` key absent from `PRICE_MAP`/`CORTEX_PRICE_MAP`/
  runtime-`registerPrices()` entries, confirmed by reading the real `PRICE_MAP` contents, e.g.
  `'openai/gpt-4o-mini'` IS priced but a made-up stub model id like `'stub-triage'` is NOT;
  `registerPrices(map)` — publicly exported, mutates a module-level custom-price map read by
  `computeCost()` before falling through to `PRICE_MAP`/`CORTEX_PRICE_MAP`).
  `packages/core/src/tools/registry.ts` (`ToolRegistry`'s constructor signature is
  `constructor(handlers: ToolHandler[] = [])` — `new ToolRegistry()` with zero handlers is a real,
  valid production instance, confirming it is usable directly in `run.spec.ts`'s fake-orbit tests
  without a hand-rolled fake or `as any`).
  `packages/orbit-workloads/package.json`, `tsconfig.json`, `tsup.config.ts`, `vitest.config.ts`
  (exact scaffold template for the new `packages/orchestrator` files); root `package.json`,
  `pnpm-workspace.yaml`, `eslint.config.js`, `tsconfig.base.json` (confirmed no config changes
  needed — the `packages/*/src/**/*.ts` glob already covers a real `packages/orchestrator/src/`
  once it exists). `evals/src/exit-gate.integration.spec.ts`,
  `evals/src/stub-servers/{local-triage-stub,byo-verdict-stub}.ts`, `evals/vitest.integration.config.ts`,
  `evals/package.json` (exact template + exact extension points for Phase 3's own exit gate).
  `packages/orchestrator/README.md` (currently the ONLY file in the package — no `package.json`
  exists yet, confirmed via directory listing).
- **Existing patterns / constraints:** every write to the evidence log goes through `appendVerdict()`
  (never a raw `store.append()` call outside that one bridge module); every stub HTTP server in this
  repo is a deterministic, input-routed `node:http` server returning `{url, close}` (or, for
  fake-slack, `{url, received, close}`); every package script set is exactly
  `{build: tsup, typecheck: tsc --noEmit, lint: eslint src, test: vitest run}`; TDD with RED
  confirmed via `Cannot find module` before every new file's implementation is written, per every
  prior phase's `progress.md` entry.
- **Pressure points / contradictions:** `BudgetGate` accepts exactly one `model` for its cost-rate
  lookup, but a run has two different model-tier clients (local triage, BYO verdict) sharing one
  `BudgetGate` — the reported per-run cost is therefore an approximation using one tier's rate for
  both tiers' recorded tokens. This is an inherited limitation of reused `packages/core` code (which
  this phase must not rebuild per its own constraint), not a Phase 3 defect — documented as a Risk,
  not silently hidden.

### Living Spec Reconciliation
- None — no `living-spec` key is declared under `## Doc Targets` in this project's `CLAUDE.md`.

### Plan-vs-Code Gaps
| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| Investigations call `appendVerdict()` internally and return the appended `Verdict`; nothing today reads `ChatResponse.usage` outside the investigation function. | `run.ts` needs per-call `Usage` to feed `BudgetGate`/`ContextGate` and Prometheus, without touching investigation files. | Design didn't specify the interception mechanism. | `instrumentClient()` decorator wraps `ctx.triageClient`/`ctx.verdictClient` before each investigation call — verified-safe because both real client factories return plain object literals. |
| `BudgetGate`/`ContextGate` (`packages/core`) exist but have zero callers anywhere in the repo. | `run.ts` becomes their first real caller. | None — this is exactly what Phase 3 is for; no code contradicts this. | Wire directly, no modification to `packages/core`. |
| `schedule.ts`'s `ALL_INVESTIGATION_KINDS` and doc comment explicitly say "real interval/on-demand scheduling is Phase 3's job." | `scheduler.ts` (`packages/orchestrator`) implements exactly that. | None. | Implement `triggerRun()` + `startScheduler()` per the two locked user decisions. |
| `LLMClient.chat()` has no cancellation signal in its published contract. | Design wants a "wall-clock timeout... treated identically to a gate halt." | A timed-out call cannot be aborted; it keeps running and may append a real verdict late, un-delivered. | `raceWithTimeout()` self-`.catch()`s the losing promise (prevents an unhandled-rejection crash); the late-append trade-off is documented as an accepted Risk, matching this project's own "surface it, don't silently avoid it" convention (REM-FIX precedent). |
| `BudgetGate` takes exactly one `model` string for its cost-rate lookup. | A run uses two model tiers sharing one `BudgetGate`. | Reported cost is an approximation, not per-tier-accurate. | Documented as an accepted, inherited limitation (Risk); not rebuilt this phase per the reuse constraint. |
| `RunSession.complete(latency_ms, usage)` (`@ai-craft/agent-observer`, confirmed via its compiled `run-session.js`) has no `cost_usd` parameter and can never populate one; `prometheus-sink.ts`'s `onEvent()` reads `event.cost_usd` (defaulting to 0 when non-finite) as the metric value. | `instrumentClient()` must make `agent_observer_cost_usd_total` report a real, nonzero number, not always 0. | Calling `.complete()` (as an earlier draft of this plan did) would make the accept line's Prometheus metric *exist* but its value would always be `0` — satisfied in name only. | `instrumentClient()` now computes `computeCost(client.provider, client.model.id, usage.inputTokens, usage.outputTokens) ?? 0` (real, exported helper) and calls the public `session.emit({event_type:'run_complete', latency_ms, usage, cost_usd})` directly instead of `.complete()` — see Durable Decision 8. |

### Assumption Ledger
- **Proven by code:** all 4 investigations self-append; `VerdictStatusSchema` already includes
  `'Inconclusive'`; `OrbitSchema` already includes `'Orchestrator'`; `createOpenAI()`/
  `createModelRouter()` return safely-spreadable plain object literals; `RunSession` accepts a
  shared `runId` across multiple instances for correlation; `ChatRequest` has no abort/cancellation
  field; `packages/orchestrator` currently has no `package.json` (README-only stub);
  `RunSession.complete()` never sets `cost_usd` (confirmed via its compiled implementation) while
  `RunSession.emit()` is public and does accept it; `computeCost()` and `registerPrices()` are both
  publicly exported from `@ai-craft/agent-observer`'s top-level barrel; `computeCost()` returns
  `null` (not a thrown error) for any provider/model pair absent from its price maps;
  `ToolRegistry`'s constructor defaults to zero handlers, making `new ToolRegistry()` a real, valid
  instance usable directly in tests.
- **Inferred:** a 120s default investigation timeout is a reasonable default for a real (non-stub)
  model endpoint without being so long it defeats the "stuck-loop" safety intent (no explicit value
  was specified anywhere in `plan_v1.md`/the design).
- **Needs user confirmation:** none.

### Fresh Review Resolution
**Accepted findings (all 3 blocking, verified against the real repo before fixing):**
- **Finding 1 (Prometheus cost always 0):** Confirmed by reading `@ai-craft/agent-observer`'s
  compiled `run-session.js` — `.complete(latency_ms, usage)` never sets `cost_usd`. Fixed:
  `instrumentClient()` now computes cost via the package's own exported `computeCost()` and emits it
  via the public `session.emit({event_type:'run_complete', ..., cost_usd})` instead of `.complete()`
  (Durable Decision 8; P3.2 Step 2). Strengthened P3.2's own unit tests with a new
  known-priced-model cost assertion, and strengthened P3.7's exit-gate cost test to parse and assert
  the metric's numeric *value* is `> 0` (via `registerPrices()` for the exit gate's stub model ids —
  itself a real, exported mechanism, not an invented one), not just that the metric name string is
  present.
- **Finding 2 (grep count contradicts shown code):** Confirmed the plan's own P3.5 `run.ts` example
  had 2 literal `await appendVerdict` call sites against an Acceptance Check asserting exactly 1.
  Fixed by restructuring the loop so each failure branch only *builds* the `Inconclusive` `Verdict`
  object; the actual append happens once, after the branching (Durable Decision 9; P3.5 Step 2). The
  double-append-safety design itself (investigations self-append; `run.ts` only appends
  `Inconclusive`) is unchanged — only the source-text call-site count changed, so the plan's own
  Acceptance Check and its own shown code now agree.
- **Finding 3 (`RunConfig.registry` required but omitted in example tests):** Confirmed
  `run.spec.ts`'s shown `triggerRun({...})` calls omitted the required `registry` field. Rejected
  making `registry` optional (a production caller silently omitting it against a real orbit would
  fail far from the actual bug). Fixed by keeping `registry` required and passing a real
  `new ToolRegistry()` (zero handlers — a genuine, valid instance of the real class, not a fake or
  `as any`) in every `triggerRun(...)` call shown in P3.5's test examples.

**Non-blocking observations — resolution (both addressed cheaply rather than deferred):**
- **`PrometheusExporter` leaks one HTTP listener per `triggerRun()` tick under `scheduler.ts`'s
  `setInterval`:** Not fixed this phase — sharing one long-lived exporter across ticks would require
  restructuring `RunConfig`/`triggerRun()` to accept an externally-owned observer instead of
  constructing one per run, a larger structural change than this revision's scope. Documented
  explicitly as an accepted Phase 3 scope limitation in the Risks table (previously undocumented).
- **Exit gate's budget-exhausted scenario only covers `maxUsdPerRun: 0` (halts before any
  investigation), not mid-run exhaustion:** Left as-is — the reviewer's own framing confirms this is
  acceptable scope for the accept line as written ("ends with an Inconclusive verdict, not a crash,"
  not "at every possible exhaustion point"). Documented as a known, intentionally out-of-scope test
  gap in the Risks table rather than silently left unmentioned.

### Current State
`packages/orchestrator/` contains only `README.md`. No `package.json`, `tsconfig.json`, source, or
tests exist. `packages/core` and `packages/orbit-workloads` are both complete and independently
verified (Phase 0–2 closed per `progress.md`). `BudgetGate`/`ContextGate` have zero callers anywhere
in the repo today.

### Alternatives
- **Alternative A (chosen): `instrumentClient()` decorator wrapping `LLMClient`.** Zero changes to
  `packages/orbit-workloads`; the interception point is exactly where `Usage` data already flows
  (every `.chat()` call), so no new plumbing is needed inside investigations.
- **Alternative B (rejected): thread `budgetGate`/`contextGate` directly into `InvestigationContext`
  and have each investigation call `.recordUsage()`/`.check()` itself around its own `.chat()`
  calls.** Rejected because it requires modifying all 4 investigation files (out of scope per this
  plan's own constraints — "Do not re-plan or touch anything in... `packages/orbit-workloads`'s
  already-built... investigations") and duplicates the same boilerplate 4 times instead of once in
  a shared decorator.

### Drawbacks
- The decorator pattern means gate-halt errors surface to `run.ts` as a generic thrown error from
  inside an investigation's `await ctx.verdictClient.chat(...)` call, distinguishable from a "real"
  investigation failure only by `instanceof ContextGateHaltError` — a caller reading investigation
  code alone (without knowing about `run.ts`'s wrapping) could be confused about where a
  `ContextGateHaltError` comes from. Mitigated by a doc comment on `instrument-client.ts` and by
  `run.ts` mapping the reason string explicitly (`'context'` vs `'error'` vs `'timeout'` vs
  `'budget'`) into the returned `RunResult`.
- `BudgetGate`'s single-model cost-rate approximation (see Plan-vs-Code Gaps) means the Prometheus
  cost figure is directionally correct but not per-tier-precise — acceptable for proving the accept
  line ("cost per run is reported"), not acceptable as a production billing figure without a
  `packages/core` enhancement (out of scope).

### Critical-Path Verification Design
- Behavior contract: Not required (`standard` rigor).
- Edge-case catalog: Not required as a formal artifact; covered concretely by Acceptance Checks below
  (gate-halt, timeout, investigation-throw, delivery-failure, dedup, append-once).
- Provable properties: None formally required.
- Purity boundary map: Not required.
- Verification strategy: unit tests per module with fakes (fast gates, fake orbits, local HTTP
  stubs) + one real `kind`-cluster integration exit gate proving all 3 accept lines end to end.

### Phase Dependency Map
- P3.0 (scaffold): depends on nothing new; creates the package skeleton every later phase writes
  into.
- P3.1 (orbit-registry): depends on P3.0; creates the typed constant P3.5 (`run.ts`) imports.
- P3.2 (instrument-client): depends on P3.0; creates the decorator P3.5 injects into
  `InvestigationContext`.
- P3.3 (correlation): depends on P3.0; creates the dedup function P3.5 calls before delivery.
- P3.4 (delivery): depends on P3.0; creates `deliverToSlack`/`deliverToWebhook`/
  `startFakeSlackStub`, all consumed by P3.5 and the exit gate.
- P3.5 (run.ts): depends on P3.1–P3.4; the core orchestration loop, the one file every accept line
  is proven against.
- P3.6 (scheduler + barrel): depends on P3.5; thin wrapper + public exports.
- P3.7 (exit gate): depends on P3.6 (imports the finished public barrel); real `kind`-cluster proof
  of all 3 accept lines; also depends on Phase 2's `evals/` fixtures/stub-servers being unchanged
  (verified, not modified).
- P3.8 (progress.md / close-out): depends on P3.7's verified command output.

### Phase Plan

#### P3.0 — Package scaffold (strategy: mvp_first)
> **Exit Criteria:** `pnpm -F @orbital/orchestrator run typecheck` and `... run lint` both exit 0
> against an empty `src/index.ts`; `pnpm install` resolves the new package into the workspace.

- **Files:**
  - Create: `packages/orchestrator/package.json`
  - Create: `packages/orchestrator/tsconfig.json`
  - Create: `packages/orchestrator/tsup.config.ts`
  - Create: `packages/orchestrator/vitest.config.ts`
  - Create: `packages/orchestrator/src/index.ts` (empty placeholder, filled in by P3.6)

**Task 1: Write `package.json`** (exact template from `packages/orbit-workloads/package.json`,
adjusted name/deps):
```json
{
  "name": "@orbital/orchestrator",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "engines": { "node": ">=22.0.0" },
  "scripts": {
    "build": "tsup",
    "typecheck": "tsc --noEmit",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@ai-craft/agent-llm": "0.1.1",
    "@ai-craft/agent-observer": "0.1.0",
    "@orbital/core": "workspace:*",
    "@orbital/orbit-workloads": "workspace:*"
  },
  "devDependencies": {}
}
```

**Task 2: Write `tsconfig.json`** (exact template from `packages/orbit-workloads/tsconfig.json`):
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "types": ["node", "vitest/globals"]
  },
  "include": ["src"]
}
```

**Task 3: Write `tsup.config.ts`** (exact template):
```ts
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: true,
  clean: true,
});
```

**Task 4: Write `vitest.config.ts`** (exact template):
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['src/**/*.spec.ts'],
    environment: 'node',
  },
});
```

**Task 5: Write placeholder `src/index.ts`:**
```ts
export {};
```

**Step: Run install + typecheck**
Run: `pnpm install && pnpm -F @orbital/orchestrator run typecheck && pnpm -F @orbital/orchestrator run lint`
Expected: EXIT 0, no errors (empty package builds clean).

**Step: Commit**
```bash
git add packages/orchestrator/package.json packages/orchestrator/tsconfig.json packages/orchestrator/tsup.config.ts packages/orchestrator/vitest.config.ts packages/orchestrator/src/index.ts
git commit -m "chore(orchestrator): scaffold package"
```

---

#### P3.1 — `orbit-registry.ts` (strategy: mvp_first)
> **Exit Criteria:** `WORKLOADS_ORBIT.investigationKinds` equals
> `ALL_INVESTIGATION_KINDS` from `@orbital/orbit-workloads`, proven by a passing test.

- **Files:**
  - Create: `packages/orchestrator/src/orbit-registry.ts`
  - Test: `packages/orchestrator/src/orbit-registry.spec.ts`

**Step 1: Write failing test**
```ts
import { describe, test, expect } from 'vitest';
import { ALL_INVESTIGATION_KINDS } from '@orbital/orbit-workloads';
import { WORKLOADS_ORBIT } from './orbit-registry.js';

describe('WORKLOADS_ORBIT', () => {
  test('exposes kind "workloads" and all 4 investigation kinds', () => {
    expect(WORKLOADS_ORBIT.kind).toBe('workloads');
    expect(WORKLOADS_ORBIT.investigationKinds).toEqual(ALL_INVESTIGATION_KINDS);
  });
});
```
Run: `pnpm -F @orbital/orchestrator exec vitest run orbit-registry`
Expected: FAIL — `Cannot find module './orbit-registry.js'`

**Step 2: Implement**
```ts
import { ALL_INVESTIGATION_KINDS, type InvestigationKind } from '@orbital/orbit-workloads';

/** Phase 3's typed registration for the (currently only) orbit. See this plan's Durable
 *  Decision 6 / Differences From Agreement for why this is a concrete constant, not a generic
 *  plugin interface — a second orbit does not exist yet. */
export const WORKLOADS_ORBIT = {
  kind: 'workloads' as const,
  investigationKinds: ALL_INVESTIGATION_KINDS satisfies InvestigationKind[],
};
```

**Step 3: Run test, verify passes**
Run: `pnpm -F @orbital/orchestrator exec vitest run orbit-registry`
Expected: PASS

**Step 4: Commit**
```bash
git add packages/orchestrator/src/orbit-registry.ts packages/orchestrator/src/orbit-registry.spec.ts
git commit -m "feat(orchestrator): add WORKLOADS_ORBIT registration"
```

---

#### P3.2 — `instrument-client.ts` (strategy: incremental)
> **Exit Criteria:** a wrapped `LLMClient`'s `chat()` call (a) records usage on both a `BudgetGate`
> and `ContextGate`, (b) emits a `run_complete` event on the shared bus with the wrapped client's own
> `provider`/`model` AND a real, non-zero `cost_usd` computed via `computeCost()` when the model is
> price-known, (c) throws `ContextGateHaltError` and never dispatches the call when the context gate
> reports `halt` beforehand, (d) forwards `provider`/`auth`/`model`/`cacheControl` unchanged, and
> (e) round-trips `.with()` through another instrumented wrapper.

- **Files:**
  - Create: `packages/orchestrator/src/instrument-client.ts`
  - Test: `packages/orchestrator/src/instrument-client.spec.ts`

**Step 1: Write failing tests** (use a small hand-rolled `fakeClient()` typed fake — not
`@ai-craft/agent-llm`'s own `createFake()` helper, whose `FakeOpts` scripts `StreamEvent[]`
sequences rather than letting a test set an exact `ChatResponse.usage` per call directly; this
matches Phase 2's own established convention of hand-rolled typed fakes over type-erased/generic
test doubles, REM-FIX finding 4. A real `EventBus` from `@ai-craft/agent-observer` is NOT
re-exported by `@orbital/core`, so import `EventBus`/`RunSession` directly from
`@ai-craft/agent-observer`, matching `packages/core/src/run-observer.ts`'s own import style):
```ts
import { describe, test, expect, vi } from 'vitest';
import { EventBus } from '@ai-craft/agent-observer';
import type { LLMClient, Usage } from '@ai-craft/agent-llm';
import { BudgetGate, ContextGate } from '@orbital/core';
import { instrumentClient, ContextGateHaltError } from './instrument-client.js';

function fakeClient(usage: Usage, modelId = 'stub-model'): LLMClient {
  return {
    provider: 'openai',
    auth: 'api-key',
    model: { id: modelId, tier: 'routine' },
    with: (o) => fakeClient(usage, modelId),
    chat: async () => ({ content: [{ type: 'text', text: 'ok' }], usage, stopReason: 'end_turn' }),
    stream: async function* () {},
    cacheControl: (b) => b,
  };
}

describe('instrumentClient', () => {
  test('records usage on both gates after a successful chat() call', async () => {
    const usage: Usage = { inputTokens: 100, outputTokens: 50 };
    const budgetGate = new BudgetGate({ maxUsd: 100, model: 'stub-model' });
    const contextGate = new ContextGate({ modelContext: 1000 });
    const client = instrumentClient(fakeClient(usage), {
      budgetGate, contextGate, bus: new EventBus(), runId: 'run-1',
    });
    await client.chat({ messages: [] });
    expect(contextGate.percentFull()).toBeCloseTo(150 / 1000);
  });

  test('emits a run_complete event on the shared bus with the client\'s own provider/model', async () => {
    const bus = new EventBus();
    const sink = { onEvent: vi.fn() };
    bus.register(sink);
    const client = instrumentClient(
      fakeClient({ inputTokens: 1, outputTokens: 1 }),
      { budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus, runId: 'run-2' },
    );
    await client.chat({ messages: [] });
    expect(sink.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'run_complete', provider: 'openai', model: 'stub-model', run_id: 'run-2',
        cost_usd: expect.any(Number),
      }),
    );
  });

  test('computes and emits a real, non-zero cost_usd for a known-priced model', async () => {
    const bus = new EventBus();
    const sink = { onEvent: vi.fn() };
    bus.register(sink);
    // gpt-4o-mini is a real entry in @ai-craft/agent-observer's PRICE_MAP: $0.15/1M input,
    // $0.60/1M output. 1,000,000 input + 1,000,000 output tokens => exactly $0.75.
    const usage: Usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    const client = instrumentClient(
      fakeClient(usage, 'gpt-4o-mini'),
      { budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus, runId: 'run-cost' },
    );
    await client.chat({ messages: [] });
    expect(sink.onEvent).toHaveBeenCalledWith(expect.objectContaining({ cost_usd: 0.75 }));
  });

  test('coalesces cost_usd to 0 (not null/undefined/NaN) for an unpriced model id', async () => {
    const bus = new EventBus();
    const sink = { onEvent: vi.fn() };
    bus.register(sink);
    const client = instrumentClient(
      fakeClient({ inputTokens: 100, outputTokens: 50 }, 'stub-model'),
      { budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus, runId: 'run-unpriced' },
    );
    await client.chat({ messages: [] });
    expect(sink.onEvent).toHaveBeenCalledWith(expect.objectContaining({ cost_usd: 0 }));
  });

  test('throws ContextGateHaltError and never calls the underlying client when context gate is halted', async () => {
    const contextGate = new ContextGate({ modelContext: 10 });
    contextGate.recordUsage({ inputTokens: 9, outputTokens: 0 }); // 90% full -> halt
    const underlying = fakeClient({ inputTokens: 1, outputTokens: 1 });
    const chatSpy = vi.spyOn(underlying, 'chat');
    const client = instrumentClient(underlying, {
      budgetGate: new BudgetGate(), contextGate, bus: new EventBus(), runId: 'run-3',
    });
    await expect(client.chat({ messages: [] })).rejects.toThrow(ContextGateHaltError);
    expect(chatSpy).not.toHaveBeenCalled();
  });

  test('forwards provider/auth/model/cacheControl unchanged', () => {
    const underlying = fakeClient({ inputTokens: 0, outputTokens: 0 });
    const client = instrumentClient(underlying, {
      budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus: new EventBus(), runId: 'run-4',
    });
    expect(client.provider).toBe('openai');
    expect(client.auth).toBe('api-key');
    expect(client.model).toEqual({ id: 'stub-model', tier: 'routine' });
  });
});
```
Run: `pnpm -F @orbital/orchestrator exec vitest run instrument-client`
Expected: FAIL — `Cannot find module './instrument-client.js'`

**Step 2: Implement**
```ts
import type { LLMClient, ChatRequest, ChatResponse, Usage } from '@ai-craft/agent-llm';
import { EventBus, RunSession, computeCost, type AgentUsage } from '@ai-craft/agent-observer';
import type { BudgetGate, ContextGate } from '@orbital/core';

export class ContextGateHaltError extends Error {
  constructor(percentFull: number) {
    super(`ContextGate halted before dispatching chat() call: ${(percentFull * 100).toFixed(1)}% of context window used`);
    this.name = 'ContextGateHaltError';
  }
}

export interface InstrumentClientOpts {
  budgetGate: BudgetGate;
  contextGate: ContextGate;
  bus: EventBus;
  runId: string;
}

function toAgentUsage(usage: Usage): AgentUsage {
  const total = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheCreationTokens ?? 0);
  return {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    total_tokens: total,
    token_source: 'api',
  };
}

/** Wraps a real LLMClient so every chat() call feeds a shared per-run BudgetGate and a
 *  per-investigation ContextGate, and emits a run_complete/error event on the shared EventBus —
 *  without any investigation file (packages/orbit-workloads) knowing this wrapping exists. See
 *  this plan's Durable Decisions 2-4 and 8. Safe to spread `{...client}` because every real
 *  LLMClient factory in this codebase (createOpenAI, createModelRouter) returns a plain object
 *  literal, not a class instance — verified by reading both implementations. */
export function instrumentClient(client: LLMClient, opts: InstrumentClientOpts): LLMClient {
  const session = new RunSession(opts.bus, client.provider, client.model.id, { runId: opts.runId });

  const instrumented: LLMClient = {
    ...client,
    with(overrides) {
      return instrumentClient(client.with(overrides), opts);
    },
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const gateResult = opts.contextGate.check();
      if (gateResult.action === 'halt') {
        throw new ContextGateHaltError(opts.contextGate.percentFull());
      }
      const start = Date.now();
      try {
        const resp = await client.chat(req);
        const latencyMs = Date.now() - start;
        opts.budgetGate.recordUsage(resp.usage);
        opts.contextGate.recordUsage(resp.usage);
        // RunSession.complete() has NO cost parameter (confirmed by reading its compiled
        // implementation) — it can never populate AgentRunEvent.cost_usd, which would leave
        // Prometheus's agent_observer_cost_usd_total permanently at 0. computeCost() is the real,
        // exported helper for this; it returns null for any provider/model pair with no known
        // price (coalesced to 0 here, not thrown). session.emit() (not .complete()) is used
        // directly because it is the only public method that can carry cost_usd through.
        const costUsd = computeCost(
          client.provider, client.model.id, resp.usage.inputTokens, resp.usage.outputTokens,
        ) ?? 0;
        session.emit({
          event_type: 'run_complete', latency_ms: latencyMs, usage: toAgentUsage(resp.usage), cost_usd: costUsd,
        });
        return resp;
      } catch (err) {
        session.error(err);
        throw err;
      }
    },
    // stream() is never called by any current investigation (grep-confirmed) — passed through
    // unwrapped, undocumented gap noted in this plan's Risks, not fixed this phase.
  };
  return instrumented;
}
```

**Step 3: Run tests, verify pass**
Run: `pnpm -F @orbital/orchestrator exec vitest run instrument-client`
Expected: PASS (all 6 tests)

**Step 4: Commit**
```bash
git add packages/orchestrator/src/instrument-client.ts packages/orchestrator/src/instrument-client.spec.ts
git commit -m "feat(orchestrator): add instrumentClient() gate/observability decorator"
```

---

#### P3.3 — `correlation.ts` (strategy: mvp_first)
> **Exit Criteria:** given 2 entries with the same `investigationKind` + `affectedAsset`, dedup
> returns only the first; given 4 entries with 4 distinct subjects, all 4 survive.

- **Files:**
  - Create: `packages/orchestrator/src/correlation.ts`
  - Test: `packages/orchestrator/src/correlation.spec.ts`

**Step 1: Write failing tests**
```ts
import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { dedupBySubject, type RunEntry } from './correlation.js';

function fakeVerdict(overrides: Partial<Verdict['affectedAsset']>): Verdict {
  return {
    id: 'VRD-x', severity: 'LOW', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: '', whatHappened: '', timeline: [], evidence: [],
    checked: [],
    recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: overrides, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

describe('dedupBySubject', () => {
  test('drops a second entry with the same investigationKind + affectedAsset subject', () => {
    const entries: RunEntry[] = [
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1' }) },
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1' }) },
    ];
    expect(dedupBySubject(entries)).toHaveLength(1);
  });

  test('keeps entries with 4 distinct subjects', () => {
    const entries: RunEntry[] = [
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1' }) },
      { investigationKind: 'privileged-pod-appeared', verdict: fakeVerdict({ namespace: 'ns', pod: 'p2' }) },
      { investigationKind: 'unusual-egress-from-events', verdict: fakeVerdict({ namespace: 'ns', pod: 'p3' }) },
      { investigationKind: 'service-account-cluster-admin', verdict: fakeVerdict({ namespace: 'ns', serviceAccount: 'sa1' }) },
    ];
    expect(dedupBySubject(entries)).toHaveLength(4);
  });
});
```
Run: `pnpm -F @orbital/orchestrator exec vitest run correlation`
Expected: FAIL — `Cannot find module './correlation.js'`

**Step 2: Implement**
```ts
import type { Verdict } from '@orbital/core';

export interface RunEntry {
  investigationKind: string;
  verdict: Verdict;
}

/** Subject key = {investigationKind, affectedAsset} per this plan's design — window is one run
 *  (a full cross-run correlation window is a config knob deferred to a later phase; a single
 *  run's scope is sufficient to prove the "no duplicates" accept line). First-seen wins. */
function subjectKey(entry: RunEntry): string {
  const a = entry.verdict.affectedAsset;
  return JSON.stringify([
    entry.investigationKind,
    a.namespace ?? null, a.pod ?? null, a.serviceAccount ?? null, a.node ?? null, a.owner ?? null,
  ]);
}

export function dedupBySubject(entries: RunEntry[]): RunEntry[] {
  const seen = new Set<string>();
  const result: RunEntry[] = [];
  for (const entry of entries) {
    const key = subjectKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}
```

**Step 3: Run tests, verify pass**
Run: `pnpm -F @orbital/orchestrator exec vitest run correlation`
Expected: PASS

**Step 4: Commit**
```bash
git add packages/orchestrator/src/correlation.ts packages/orchestrator/src/correlation.spec.ts
git commit -m "feat(orchestrator): add dedupBySubject() correlation"
```

---

#### P3.4 — Delivery: `slack.ts`, `webhook.ts`, `fake-slack-stub.ts` (strategy: parallel_team)
> **Exit Criteria:** `deliverToSlack`/`deliverToWebhook` POST the expected JSON body to a given URL
> and return `{ok:true}` on 2xx / `{ok:false, error}` on non-2xx or network failure, proven against
> `startFakeSlackStub()`'s local HTTP server.

- **Files:**
  - Create: `packages/orchestrator/src/delivery/slack.ts`
  - Test: `packages/orchestrator/src/delivery/slack.spec.ts`
  - Create: `packages/orchestrator/src/delivery/webhook.ts`
  - Test: `packages/orchestrator/src/delivery/webhook.spec.ts`
  - Create: `packages/orchestrator/src/delivery/fake-slack-stub.ts`
  - Test: `packages/orchestrator/src/delivery/fake-slack-stub.spec.ts`

All 3 files are independent of each other ([P] parallelizable within this phase — no shared file
dependencies).

**[P] Task A: `fake-slack-stub.ts`** (same `node:http` pattern as
`evals/src/stub-servers/local-triage-stub.ts`, but capturing every received body instead of
routing a canned response):

Step 1 — failing test:
```ts
import { describe, test, expect, afterEach } from 'vitest';
import { startFakeSlackStub, type FakeSlackStubHandle } from './fake-slack-stub.js';

describe('startFakeSlackStub', () => {
  let handle: FakeSlackStubHandle;
  afterEach(async () => { await handle?.close(); });

  test('captures a POSTed JSON body and responds 200', async () => {
    handle = await startFakeSlackStub();
    const res = await fetch(handle.url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(res.status).toBe(200);
    expect(handle.received).toEqual([{ text: 'hello' }]);
  });
});
```
Run: `pnpm -F @orbital/orchestrator exec vitest run fake-slack-stub`
Expected: FAIL — `Cannot find module './fake-slack-stub.js'`

Step 2 — implement:
```ts
import { createServer } from 'node:http';

export interface FakeSlackStubHandle {
  url: string;
  received: Array<{ text: string }>;
  close: () => Promise<void>;
}

/** Orchestrator-owned deterministic fake Slack incoming-webhook stub for the exit gate's
 *  delivery accept line — same node:http pattern as evals/src/stub-servers/*.ts, but this stub
 *  captures every request instead of routing a canned response, since the exit gate needs to
 *  assert what WAS delivered, not feed a scripted model response. */
export function startFakeSlackStub(): Promise<FakeSlackStubHandle> {
  const received: Array<{ text: string }> = [];
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push(JSON.parse(body || '{}'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    server.listen(0, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        received,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
```
Step 3: Run test, verify PASS. Step 4: commit
(`git commit -m "feat(orchestrator): add startFakeSlackStub() delivery test stub"`).

**[P] Task B: `slack.ts`**

Step 1 — failing test:
```ts
import { describe, test, expect, afterEach } from 'vitest';
import { startFakeSlackStub, type FakeSlackStubHandle } from './fake-slack-stub.js';
import { deliverToSlack } from './slack.js';
import type { Verdict } from '@orbital/core';

const VERDICT: Verdict = {
  id: 'VRD-1', severity: 'HIGH', confidence: 1, confidenceRationale: '', status: 'Open',
  issuedAt: '2026-01-01T00:00:00Z', title: 'Crash loop', whatHappened: 'Pod crashed.',
  timeline: [], evidence: [], checked: [],
  recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
  affectedAsset: { namespace: 'ns', pod: 'p1' },
  investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
};

describe('deliverToSlack', () => {
  let handle: FakeSlackStubHandle;
  afterEach(async () => { await handle?.close(); });

  test('POSTs verdict text and a UI link, returns ok:true on 2xx', async () => {
    handle = await startFakeSlackStub();
    const result = await deliverToSlack(VERDICT, { webhookUrl: handle.url, uiBaseUrl: 'https://ui.example' });
    expect(result).toEqual({ ok: true });
    expect(handle.received[0].text).toContain('Crash loop');
    expect(handle.received[0].text).toContain('https://ui.example/verdicts/VRD-1');
  });

  test('returns ok:false with an error on network failure', async () => {
    const result = await deliverToSlack(VERDICT, { webhookUrl: 'http://127.0.0.1:1' });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
```
Run: `pnpm -F @orbital/orchestrator exec vitest run delivery/slack`
Expected: FAIL — `Cannot find module './slack.js'`

Step 2 — implement:
```ts
import type { Verdict } from '@orbital/core';

export interface SlackDeliveryOpts {
  webhookUrl: string;
  uiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}
export interface DeliveryResult { ok: boolean; error?: string; }

function renderSlackText(verdict: Verdict, uiBaseUrl?: string): string {
  const link = uiBaseUrl ? `${uiBaseUrl}/verdicts/${verdict.id}` : `(no UI configured) verdict id: ${verdict.id}`;
  return `*[${verdict.severity}] ${verdict.title}*\n${verdict.whatHappened}\n${link}`;
}

export async function deliverToSlack(verdict: Verdict, opts: SlackDeliveryOpts): Promise<DeliveryResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(opts.webhookUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: renderSlackText(verdict, opts.uiBaseUrl) }),
    });
    if (!res.ok) return { ok: false, error: `Slack webhook responded ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
```
Step 3: PASS. Step 4: commit (`git commit -m "feat(orchestrator): add deliverToSlack()"`).

**[P] Task C: `webhook.ts`** — same structure as Task B, POSTing `JSON.stringify(verdict)` (the
whole verdict, not just text) to `opts.url`; test asserts the stub server (any local `node:http`
capture server, or reuse `startFakeSlackStub`-shaped local capture inline in the spec) receives the
full verdict object with `id === 'VRD-1'`.

Step 1 — failing test:
```ts
import { describe, test, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { deliverToWebhook } from './webhook.js';
import type { Verdict } from '@orbital/core';

const VERDICT: Verdict = { /* same fixture as slack.spec.ts */ } as Verdict;

describe('deliverToWebhook', () => {
  let server: Server;
  let url: string;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  test('POSTs the full verdict JSON, returns ok:true on 2xx', async () => {
    let receivedBody = '';
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => { receivedBody = body; res.writeHead(200); res.end('{}'); });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

    const result = await deliverToWebhook(VERDICT, { url });
    expect(result).toEqual({ ok: true });
    expect(JSON.parse(receivedBody).id).toBe('VRD-1');
  });
});
```
Step 2 — implement:
```ts
import type { Verdict } from '@orbital/core';
import type { DeliveryResult } from './slack.js';

export interface WebhookDeliveryOpts {
  url: string;
  fetchImpl?: typeof fetch;
}

export async function deliverToWebhook(verdict: Verdict, opts: WebhookDeliveryOpts): Promise<DeliveryResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(opts.url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(verdict),
    });
    if (!res.ok) return { ok: false, error: `Webhook responded ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
```
Step 3: PASS. Step 4: commit
(`git commit -m "feat(orchestrator): add deliverToWebhook()"`).

---

#### P3.5 — `run.ts` (strategy: incremental)
> **Exit Criteria:** a `run.spec.ts` suite with fake orbits/fast gates proves: (1) happy path — all
> configured investigation kinds succeed, are appended exactly once (not re-appended), deduped, and
> delivered; (2) a halted `BudgetGate` produces `Inconclusive` verdicts for every remaining kind
> without throwing; (3) an investigation that throws produces one `Inconclusive` verdict and the run
> continues to the next kind; (4) a `ContextGateHaltError` is treated identically to (3); (5) a
> timed-out investigation produces an `Inconclusive` verdict and the run does not crash from the
> losing promise's eventual settlement; (6) a delivery failure does not un-append or crash the run,
> and is recorded in `RunResult.deliveryFailures`; (7) `RunResult.totalCostUsd` reflects
> `budgetGate.estimatedUsd()` and `RunResult.prometheusPort` is the real bound port.

- **Files:**
  - Create: `packages/orchestrator/src/run.ts`
  - Test: `packages/orchestrator/src/run.spec.ts`

**Step 1: Write failing tests.** Use a fake, injectable orbit (not `WORKLOADS_ORBIT`) so gate-halt/
timeout/throw scenarios are deterministic and fast — `run.ts`'s `RunConfig` therefore takes an
`orbit` parameter (defaulting to `WORKLOADS_ORBIT` + `runInvestigation` from
`@orbital/orbit-workloads` in production callers, but injectable in tests) rather than hardcoding
the import, so this phase's own unit tests don't require a real K8s registry or model endpoint.
Representative tests (full suite covers all 7 exit-criteria points above):
```ts
import { describe, test, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, ToolRegistry, type Verdict } from '@orbital/core';
import { triggerRun } from './run.js';

function fakeStore() {
  const filePath = path.join(os.tmpdir(), `orch-run-spec-${Date.now()}-${Math.random()}.jsonl`);
  return { store: new JsonlAuditStore(filePath), filePath };
}

// RunConfig.registry is required (a real orbit needs a real ToolRegistry to build its
// InvestigationContext) — every fake orbit below ignores ctx.registry, so a real, valid,
// zero-handler ToolRegistry instance (not a hand-rolled fake or `as any`) satisfies the type
// without adding any behavior these tests don't already exercise.
const EMPTY_REGISTRY = new ToolRegistry();

function fakeVerdict(id: string, pod: string): Verdict {
  return {
    id, severity: 'LOW', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: id, whatHappened: '', timeline: [], evidence: [],
    checked: [], recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: { namespace: 'ns', pod }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

test('happy path: each investigation kind self-appends once, run.ts does not re-append', async () => {
  const { store, filePath } = fakeStore();
  const appendSpy = vi.spyOn(store, 'append');
  const kinds = ['kind-a', 'kind-b'];
  const runInvestigation = vi.fn(async (kind: string) => {
    const verdict = fakeVerdict(`VRD-${kind}`, kind);
    await store.append({ timestamp: verdict.issuedAt, actor: 'orbital-orchestrator', tool: 'verdict.append', args: { verdict }, decision: 'log' });
    return verdict;
  });

  const result = await triggerRun({
    namespace: 'ns', store, registry: EMPTY_REGISTRY,
    orbit: { kind: 'fake', investigationKinds: kinds, runInvestigation },
    triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT, // see fakeLLMClient() helper
  });

  expect(appendSpy).toHaveBeenCalledTimes(2); // once per kind, by the fake investigation itself
  expect(result.delivered).toHaveLength(2);
  expect(result.inconclusive).toHaveLength(0);
  fs.rmSync(filePath, { force: true }); fs.rmSync(`${filePath}.lock`, { force: true });
});

test('budget-exhausted: remaining kinds end Inconclusive, run does not throw', async () => {
  const { store, filePath } = fakeStore();
  const kinds = ['kind-a', 'kind-b', 'kind-c'];
  const runInvestigation = vi.fn(async (kind: string) => {
    const verdict = fakeVerdict(`VRD-${kind}`, kind);
    await store.append({ timestamp: verdict.issuedAt, actor: 'x', tool: 'verdict.append', args: { verdict }, decision: 'log' });
    return verdict;
  });

  const result = await triggerRun({
    namespace: 'ns', store, registry: EMPTY_REGISTRY,
    orbit: { kind: 'fake', investigationKinds: kinds, runInvestigation },
    triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    maxUsdPerRun: 0, // halts before the very first investigation
  });

  expect(result.inconclusive).toHaveLength(3);
  expect(result.inconclusive.every((i) => i.reason === 'budget')).toBe(true);
  expect(runInvestigation).not.toHaveBeenCalled();
  const chain = await store.verifyChain();
  expect(chain.valid).toBe(true); // every Inconclusive verdict still went through appendVerdict()
  fs.rmSync(filePath, { force: true }); fs.rmSync(`${filePath}.lock`, { force: true });
});

test('investigation throws: produces one Inconclusive verdict, run continues to next kind', async () => {
  const { store, filePath } = fakeStore();
  const runInvestigation = vi.fn(async (kind: string) => {
    if (kind === 'kind-a') throw new Error('k8s api error');
    const verdict = fakeVerdict(`VRD-${kind}`, kind);
    await store.append({ timestamp: verdict.issuedAt, actor: 'x', tool: 'verdict.append', args: { verdict }, decision: 'log' });
    return verdict;
  });
  const result = await triggerRun({
    namespace: 'ns', store, registry: EMPTY_REGISTRY,
    orbit: { kind: 'fake', investigationKinds: ['kind-a', 'kind-b'], runInvestigation },
    triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
  });
  expect(result.inconclusive).toEqual([{ investigationKind: 'kind-a', verdictId: expect.any(String), reason: 'error' }]);
  expect(result.delivered).toHaveLength(1); // kind-b still succeeded
});

test('wall-clock timeout: hung investigation ends Inconclusive, run does not crash on late resolution', async () => {
  const { store, filePath } = fakeStore();
  let resolveHung!: () => void;
  const hung = new Promise<Verdict>((r) => { resolveHung = () => r(fakeVerdict('VRD-late', 'late')); });
  const runInvestigation = vi.fn(async (kind: string) => (kind === 'kind-a' ? hung : fakeVerdict(`VRD-${kind}`, kind)));

  const result = await triggerRun({
    namespace: 'ns', store, registry: EMPTY_REGISTRY,
    orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
    triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    investigationTimeoutMs: 20,
  });
  expect(result.inconclusive[0].reason).toBe('timeout');
  resolveHung(); // let the losing promise settle after the run already returned
  await new Promise((r) => setTimeout(r, 10)); // give any unhandled-rejection a chance to surface
  // no assertion needed beyond "test process did not crash" — Node 22 terminates the process on
  // an unhandled rejection, so reaching this line at all is the proof.
});

test('delivery failure does not crash the run and is recorded', async () => {
  const { store } = fakeStore();
  const runInvestigation = vi.fn(async (kind: string) => fakeVerdict(`VRD-${kind}`, kind));
  const result = await triggerRun({
    namespace: 'ns', store, registry: EMPTY_REGISTRY,
    orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
    triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    slack: { webhookUrl: 'http://127.0.0.1:1' }, // unreachable port -> guaranteed failure
  });
  expect(result.deliveryFailures).toEqual([{ investigationKind: 'kind-a', target: 'slack', error: expect.any(String) }]);
});
```
(A `fakeLLMClient()`/`FAKE_CLIENT` helper — same shape as P3.2's `fakeClient()` — is extracted into
a small `test-helpers.ts` in this same directory, mirroring
`packages/orbit-workloads/src/investigations/test-helpers.ts`'s own precedent, since it is reused
across ≥3 spec files here (`run.spec.ts`, and any future orchestrator spec needing a fake client) —
rule of three, same convention Phase 2 already established.)

Run: `pnpm -F @orbital/orchestrator exec vitest run run.spec`
Expected: FAIL — `Cannot find module './run.js'`

**Step 2: Implement `run.ts`**
```ts
import { appendVerdict, BudgetGate, ContextGate, createRunObserver, type AuditStore, type Verdict } from '@orbital/core';
import type { LLMClient } from '@ai-craft/agent-llm';
import type { ToolRegistry } from '@orbital/core';
import { instrumentClient, ContextGateHaltError } from './instrument-client.js';
import { dedupBySubject, type RunEntry } from './correlation.js';
import { deliverToSlack, type SlackDeliveryOpts } from './delivery/slack.js';
import { deliverToWebhook, type WebhookDeliveryOpts } from './delivery/webhook.js';
import { WORKLOADS_ORBIT } from './orbit-registry.js';
import { runInvestigation as runWorkloadsInvestigation, type InvestigationContext } from '@orbital/orbit-workloads';

const DEFAULT_INVESTIGATION_TIMEOUT_MS = 120_000;

export class TimeoutError extends Error {}

interface OrbitLike {
  kind: string;
  investigationKinds: readonly string[];
  runInvestigation(kind: string, ctx: InvestigationContext): Promise<Verdict>;
}

export interface RunConfig {
  namespace: string;
  registry: ToolRegistry;
  triageClient: LLMClient;
  verdictClient: LLMClient;
  store: AuditStore;
  maxUsdPerRun?: number;
  investigationTimeoutMs?: number;
  now?: () => string;
  slack?: SlackDeliveryOpts;
  webhook?: WebhookDeliveryOpts;
  prometheusPort?: number;
  /** Injectable for tests; defaults to WORKLOADS_ORBIT + the real orbit-workloads dispatcher. */
  orbit?: OrbitLike;
}

export interface RunResult {
  runId: string;
  delivered: Array<{ investigationKind: string; verdictId: string }>;
  inconclusive: Array<{ investigationKind: string; verdictId: string; reason: 'budget' | 'timeout' | 'context' | 'error' }>;
  totalCostUsd: number;
  prometheusPort: number;
  deliveryFailures: Array<{ investigationKind: string; target: 'slack' | 'webhook'; error: string }>;
}

/** Builds a schema-valid Inconclusive Verdict for a halted/timed-out/thrown investigation.
 *  affectedAsset only carries {namespace} — the real subject was never resolved on this path. */
function buildInconclusiveVerdict(kind: string, namespace: string, reason: string, now: string): Verdict {
  return {
    id: `VRD-inconclusive-${kind}-${now}`,
    severity: 'LOW', confidence: 0,
    confidenceRationale: `Run halted before verdict authoring: ${reason}`,
    status: 'Inconclusive', issuedAt: now,
    title: `Inconclusive: ${kind}`,
    whatHappened: `Investigation "${kind}" did not complete: ${reason}.`,
    timeline: [{ time: now, orbit: 'Orchestrator', summary: reason, detail: `Investigation halted: ${reason}` }],
    evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible', reversibilityNote: 'No action was taken; investigation did not complete.' },
    affectedAsset: { namespace },
    investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

/** Races `promise` against a `ms` timeout. Attaches a no-op `.catch()` to `promise` itself so a
 *  late rejection after the timeout has already won does not crash the process with an unhandled
 *  rejection (Node 22 terminates on those) — same defensive pattern as
 *  packages/core/src/prometheus-sink.ts's own `this.ready.catch(...)`. The losing promise is NOT
 *  cancelled (LLMClient.chat() has no abort signal) — see this plan's Durable Decision 7. */
function raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`investigation exceeded ${ms}ms wall-clock timeout`)), ms);
  });
  return Promise.race([promise.finally(() => clearTimeout(timer)), timeout]);
}

export async function triggerRun(config: RunConfig): Promise<RunResult> {
  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const nowFn = config.now ?? (() => new Date().toISOString());
  const orbit: OrbitLike = config.orbit ?? { ...WORKLOADS_ORBIT, runInvestigation: runWorkloadsInvestigation };

  const runObserver = createRunObserver({ port: config.prometheusPort ?? 0 });
  await runObserver.prometheus.ready.catch(() => undefined); // degraded flag already handles bind failure; never throw here

  const budgetGate = new BudgetGate({ maxUsd: config.maxUsdPerRun ?? Infinity, model: config.verdictClient.model.id });
  const collected: RunEntry[] = [];
  const inconclusive: RunResult['inconclusive'] = [];

  // NOTE: exactly one `await appendVerdict(...)` call site below (Durable Decision 9 / Fresh
  // Review Resolution Finding 2) — each failure branch only *builds* an Inconclusive Verdict and
  // records its reason; the append itself happens once, after the branching, per iteration. This
  // keeps the double-append-safety design unchanged (investigations still self-append; run.ts
  // still only ever appends Inconclusive verdicts) while making this file's literal
  // `await appendVerdict` count match the Acceptance Checks' `grep -c` assertion exactly.
  for (const kind of orbit.investigationKinds) {
    let inconclusiveVerdict: Verdict | undefined;
    let inconclusiveReason: RunResult['inconclusive'][number]['reason'] | undefined;

    const budgetCheck = await budgetGate.check();
    if (budgetCheck.halt) {
      inconclusiveVerdict = buildInconclusiveVerdict(kind, config.namespace, 'budget', nowFn());
      inconclusiveReason = 'budget';
    } else {
      const contextGate = new ContextGate();
      const investigationCtx: InvestigationContext = {
        registry: config.registry,
        namespace: config.namespace,
        triageClient: instrumentClient(config.triageClient, { budgetGate, contextGate, bus: runObserver.bus, runId }),
        verdictClient: instrumentClient(config.verdictClient, { budgetGate, contextGate, bus: runObserver.bus, runId }),
        store: config.store,
        now: config.now,
      };

      try {
        const verdict = await raceWithTimeout(
          orbit.runInvestigation(kind, investigationCtx),
          config.investigationTimeoutMs ?? DEFAULT_INVESTIGATION_TIMEOUT_MS,
        );
        collected.push({ investigationKind: kind, verdict });
      } catch (err) {
        console.error(`[orchestrator] investigation "${kind}" did not complete:`, err);
        const reason = err instanceof TimeoutError ? 'timeout' : err instanceof ContextGateHaltError ? 'context' : 'error';
        inconclusiveVerdict = buildInconclusiveVerdict(kind, config.namespace, reason, nowFn());
        inconclusiveReason = reason;
      }
    }

    if (inconclusiveVerdict && inconclusiveReason) {
      await appendVerdict(config.store, inconclusiveVerdict);
      inconclusive.push({ investigationKind: kind, verdictId: inconclusiveVerdict.id, reason: inconclusiveReason });
      collected.push({ investigationKind: kind, verdict: inconclusiveVerdict });
    }
  }

  const deduped = dedupBySubject(collected);
  const delivered: RunResult['delivered'] = [];
  const deliveryFailures: RunResult['deliveryFailures'] = [];

  for (const entry of deduped) {
    let anyDelivery = false;
    if (config.slack) {
      anyDelivery = true;
      const res = await deliverToSlack(entry.verdict, config.slack);
      if (!res.ok) {
        console.error(`[orchestrator] Slack delivery failed for ${entry.verdict.id}:`, res.error);
        deliveryFailures.push({ investigationKind: entry.investigationKind, target: 'slack', error: res.error! });
      }
    }
    if (config.webhook) {
      anyDelivery = true;
      const res = await deliverToWebhook(entry.verdict, config.webhook);
      if (!res.ok) {
        console.error(`[orchestrator] Webhook delivery failed for ${entry.verdict.id}:`, res.error);
        deliveryFailures.push({ investigationKind: entry.investigationKind, target: 'webhook', error: res.error! });
      }
    }
    if (anyDelivery) delivered.push({ investigationKind: entry.investigationKind, verdictId: entry.verdict.id });
  }

  return {
    runId,
    delivered,
    inconclusive,
    totalCostUsd: budgetGate.estimatedUsd(),
    prometheusPort: runObserver.prometheus.port,
    deliveryFailures,
  };
}
```

**Step 3: Run tests, verify pass**
Run: `pnpm -F @orbital/orchestrator exec vitest run run.spec`
Expected: PASS (all scenarios)

**Step 4: Run full package suite + typecheck + lint**
Run: `pnpm -F @orbital/orchestrator run typecheck && pnpm -F @orbital/orchestrator run lint && pnpm -F @orbital/orchestrator run test`
Expected: EXIT 0

**Step 5: Commit**
```bash
git add packages/orchestrator/src/run.ts packages/orchestrator/src/run.spec.ts packages/orchestrator/src/test-helpers.ts
git commit -m "feat(orchestrator): add triggerRun() — fan-out, gates, Inconclusive-on-failure, dedup, delivery"
```

---

#### P3.6 — `scheduler.ts` + public barrel `index.ts` (strategy: mvp_first)
> **Exit Criteria:** `startScheduler(intervalMs, config)` calls `triggerRun` once per tick (proven
> with fake timers) and never throws even if `triggerRun` rejects; `index.ts` exports every public
> symbol the exit gate needs.

- **Files:**
  - Create: `packages/orchestrator/src/scheduler.ts`
  - Test: `packages/orchestrator/src/scheduler.spec.ts`
  - Modify: `packages/orchestrator/src/index.ts`

**Step 1: Write failing test**
```ts
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as runModule from './run.js';
import { startScheduler } from './scheduler.js';

describe('startScheduler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('calls triggerRun once per interval tick and stop() clears it', async () => {
    const spy = vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const { stop } = startScheduler(1000, {} as never);
    await vi.advanceTimersByTimeAsync(3000);
    expect(spy).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(spy).toHaveBeenCalledTimes(3); // no further calls after stop()
  });

  test('a rejected triggerRun() does not throw out of the interval callback', async () => {
    vi.spyOn(runModule, 'triggerRun').mockRejectedValue(new Error('boom'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { stop } = startScheduler(1000, {} as never);
    await vi.advanceTimersByTimeAsync(1000);
    expect(consoleSpy).toHaveBeenCalled();
    stop();
  });
});
```
Run: `pnpm -F @orbital/orchestrator exec vitest run scheduler`
Expected: FAIL — `Cannot find module './scheduler.js'`

**Step 2: Implement**
```ts
import { triggerRun, type RunConfig } from './run.js';

export interface SchedulerHandle { stop: () => void; }

/** Thin wrapper — the exported triggerRun() itself is what's actually unit-tested end to end
 *  (P3.5); this wrapper only proves the interval fires and errors don't escape it, matching
 *  Phase 2's own "thin wrapper, proven by direct invocation" precedent for schedule.ts. */
export function startScheduler(intervalMs: number, config: RunConfig): SchedulerHandle {
  const timer = setInterval(() => {
    triggerRun(config).catch((err) => {
      console.error('[orchestrator] scheduled run failed:', err);
    });
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
```

**Step 3: Run test, verify pass**
Run: `pnpm -F @orbital/orchestrator exec vitest run scheduler`
Expected: PASS

**Step 4: Write `index.ts` barrel**
```ts
export { triggerRun } from './run.js';
export type { RunConfig, RunResult } from './run.js';
export { startScheduler } from './scheduler.js';
export type { SchedulerHandle } from './scheduler.js';
export { dedupBySubject } from './correlation.js';
export type { RunEntry } from './correlation.js';
export { deliverToSlack } from './delivery/slack.js';
export type { SlackDeliveryOpts, DeliveryResult } from './delivery/slack.js';
export { deliverToWebhook } from './delivery/webhook.js';
export type { WebhookDeliveryOpts } from './delivery/webhook.js';
export { startFakeSlackStub } from './delivery/fake-slack-stub.js';
export type { FakeSlackStubHandle } from './delivery/fake-slack-stub.js';
export { instrumentClient, ContextGateHaltError } from './instrument-client.js';
export { WORKLOADS_ORBIT } from './orbit-registry.js';
```

**Step 5: Full package verification**
Run: `pnpm -F @orbital/orchestrator run typecheck && pnpm -F @orbital/orchestrator run lint && pnpm -F @orbital/orchestrator run test && pnpm -F @orbital/orchestrator run build`
Expected: EXIT 0 (all four)

**Step 6: Commit**
```bash
git add packages/orchestrator/src/scheduler.ts packages/orchestrator/src/scheduler.spec.ts packages/orchestrator/src/index.ts
git commit -m "feat(orchestrator): add startScheduler() and public barrel exports"
```

---

#### P3.7 — Real `kind`-cluster exit gate (strategy: mvp_first)
> **Exit Criteria:** against a real `kind` cluster with Phase 2's 4 planted incidents, all 3
> `plan_v1.md` Phase 3 accept lines pass with fresh command output.

- **Files:**
  - Create: `evals/src/exit-gate-phase3.integration.spec.ts`
  - Modify: `evals/vitest.integration.config.ts` (add the new spec to `include`)
  - Modify: `evals/package.json` (add `"@orbital/orchestrator": "workspace:*"` and
    `"@ai-craft/agent-observer": "0.1.0"` dependencies)

**Task 1: Add the workspace dependency and `@ai-craft/agent-observer`**
Edit `evals/package.json`'s `dependencies` to add `"@orbital/orchestrator": "workspace:*"`
alongside the existing `@orbital/core`/`@orbital/orbit-workloads` entries, and add
`"@ai-craft/agent-observer": "0.1.0"` (same version pin as `packages/core/package.json`) —
needed directly by this exit gate's `import { registerPrices } from '@ai-craft/agent-observer'`
(Task 3 below); `evals/` already depends on it transitively via `@orbital/core`, so this makes an
already-approved-project-wide dependency direct, not a new one (see Constraints Snapshot).
Resulting `dependencies` block:
```json
"dependencies": {
  "@ai-craft/agent-llm": "0.1.1",
  "@ai-craft/agent-observer": "0.1.0",
  "@orbital/core": "workspace:*",
  "@orbital/orbit-workloads": "workspace:*",
  "@orbital/orchestrator": "workspace:*",
  "zod": "^4.5.4"
}
```
Run: `pnpm install`
Expected: EXIT 0, lockfile updated.

**Task 2: Extend `vitest.integration.config.ts`'s `include`**
```ts
include: ['src/exit-gate.integration.spec.ts', 'src/exit-gate-phase3.integration.spec.ts'],
```
(Two-line diff to the existing `include: [...]` array; nothing else in the file changes.)

**Task 3: Write the exit gate spec.** Structurally: reuse Phase 2's `createKubeClients`/
`createWorkloadsTrustedRegistry`/6 tool creators/`createTriageClient`/`createOpenAI`/
`local-triage-stub`/`byo-verdict-stub`/fixtures exactly as `evals/src/exit-gate.integration.spec.ts`
already does, but drive everything through `triggerRun()` instead of calling `runInvestigation()`
directly per fixture.

```ts
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { JsonlAuditStore } from '@orbital/core';
import { createKubeClients, createTriageClient, createWorkloadsTrustedRegistry } from '@orbital/orbit-workloads';
import {
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import { createOpenAI } from '@ai-craft/agent-llm';
import { registerPrices } from '@ai-craft/agent-observer';
import { triggerRun, startFakeSlackStub } from '@orbital/orchestrator';
import { scoreVerdict, computeRecall } from './scorer.js';
import { startLocalTriageStub } from './stub-servers/local-triage-stub.js';
import { startByoVerdictStub } from './stub-servers/byo-verdict-stub.js';
import { CRASH_LOOP_NEW_IMAGE_FIXTURE } from './fixtures/crash-loop-new-image.fixture.js';
import { PRIVILEGED_POD_APPEARED_FIXTURE } from './fixtures/privileged-pod-appeared.fixture.js';
import { UNUSUAL_EGRESS_FIXTURE } from './fixtures/unusual-egress.fixture.js';
import { CLUSTER_ADMIN_SA_FIXTURE } from './fixtures/cluster-admin-sa.fixture.js';
import { LOCAL_TRIAGE_STUB_RESPONSES, BYO_VERDICT_STUB_RESPONSES } from './fixtures/stub-responses.js';

const NAMESPACE = 'orbital-evals';
const FIXTURES = [CRASH_LOOP_NEW_IMAGE_FIXTURE, PRIVILEGED_POD_APPEARED_FIXTURE, UNUSUAL_EGRESS_FIXTURE, CLUSTER_ADMIN_SA_FIXTURE];

function buildRegistry() {
  const { core, apps, rbac } = createKubeClients();
  return createWorkloadsTrustedRegistry([
    createListPodsTool(core), createListDeploymentsTool(apps), createListEventsTool(core),
    createReadPodLogsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
  ]);
}

describe('Phase 3 exit gate — real kind cluster', () => {
  const cleanupFns: Array<() => Promise<void>> = [];

  beforeAll(() => {
    // computeCost() (used by instrumentClient(), see P3.2) returns null — coalesced to 0 — for
    // any provider/model pair absent from @ai-craft/agent-observer's built-in price maps. This
    // exit gate's stub model ids ('stub-triage'/'stub-verdict') are intentionally NOT real,
    // priced models (they only exist to route to the local stub HTTP servers), so a real cost
    // assertion needs a real price for them. registerPrices() is the package's own exported,
    // public mechanism for exactly this — no invented API, no modification to the package's
    // source PRICE_MAP.
    registerPrices({
      'openai/stub-triage': { input: 2.5 / 1e6, output: 10.0 / 1e6 },
      'openai/stub-verdict': { input: 2.5 / 1e6, output: 10.0 / 1e6 },
    });
    execSync('kubectl wait --for=condition=Ready pod -l app=debug-tools -n orbital-evals --timeout=60s || true');
  }, 90_000);

  afterAll(async () => { for (const fn of cleanupFns) await fn(); });

  test('one run over the planted incidents yields one verdict per incident (no duplicates), delivered to a fake Slack endpoint', async () => {
    const auditLogPath = path.join(os.tmpdir(), `orbital-phase3-exit-gate-${Date.now()}.jsonl`);
    const store = new JsonlAuditStore(auditLogPath);
    const localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    const byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);
    const slackStub = await startFakeSlackStub();
    cleanupFns.push(localStub.close, byoStub.close, slackStub.close);

    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });

    const result = await triggerRun({
      namespace: NAMESPACE, registry: buildRegistry(), triageClient, verdictClient, store,
      slack: { webhookUrl: slackStub.url },
    });

    expect(result.delivered).toHaveLength(4);
    expect(result.inconclusive).toHaveLength(0);
    expect(result.deliveryFailures).toEqual([]);
    expect(slackStub.received).toHaveLength(4); // exactly one Slack POST per incident — proves "no duplicates"

    const chainResult = await store.verifyChain();
    expect(chainResult.valid).toBe(true);

    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  }, 60_000);

  test('a run whose budget is exhausted ends with Inconclusive verdicts, not a crash', async () => {
    const auditLogPath = path.join(os.tmpdir(), `orbital-phase3-exit-gate-budget-${Date.now()}.jsonl`);
    const store = new JsonlAuditStore(auditLogPath);
    const localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    const byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);
    cleanupFns.push(localStub.close, byoStub.close);

    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });

    const result = await triggerRun({
      namespace: NAMESPACE, registry: buildRegistry(), triageClient, verdictClient, store,
      maxUsdPerRun: 0, // guaranteed halt before the first investigation
    });

    expect(result.inconclusive).toHaveLength(4);
    expect(result.inconclusive.every((i) => i.reason === 'budget')).toBe(true);
    const chainResult = await store.verifyChain();
    expect(chainResult.valid).toBe(true); // every Inconclusive verdict still went through appendVerdict()

    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  }, 60_000);

  test('cost per run is reported in the Prometheus exporter', async () => {
    const auditLogPath = path.join(os.tmpdir(), `orbital-phase3-exit-gate-cost-${Date.now()}.jsonl`);
    const store = new JsonlAuditStore(auditLogPath);
    const localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    const byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);
    cleanupFns.push(localStub.close, byoStub.close);

    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });

    const result = await triggerRun({ namespace: NAMESPACE, registry: buildRegistry(), triageClient, verdictClient, store });

    const metricsRes = await fetch(`http://127.0.0.1:${result.prometheusPort}/metrics`);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain('agent_observer_cost_usd_total');
    // Not just "the metric name string is present" — parse the actual reported value(s) and
    // assert at least one is a real, non-zero number. registerPrices() in beforeAll gives
    // 'stub-triage'/'stub-verdict' a real price, so every recorded run_complete event's
    // computeCost() result is non-null and non-zero, proving accept line 3 in substance, not
    // just in letter.
    const costLines = metricsText
      .split('\n')
      .filter((line) => line.startsWith('agent_observer_cost_usd_total{'));
    expect(costLines.length).toBeGreaterThan(0);
    const costValues = costLines.map((line) => Number(line.split(' ').pop()));
    expect(costValues.some((v) => Number.isFinite(v) && v > 0)).toBe(true);
    expect(result.totalCostUsd).toBeGreaterThanOrEqual(0);

    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  }, 60_000);
});
```

**Task 4: Score against Phase 2's recall standard (defense in depth, not a new accept line)**
Within the first test above, also compute `scoreVerdict`/`computeRecall` against `FIXTURES` the same
way Phase 2's own exit gate does, logging (not asserting a new threshold — this is Phase 2's already-
proven accept line, re-confirmed here as a smoke check that `triggerRun()`'s wrapping didn't degrade
verdict content).

**Step: Run the real cluster lifecycle + exit gate (exact command sequence, matching Phase 1/2's own
recorded pattern — never touch the pre-existing `thaamiru-sandbox` cluster; only ever create/delete
a cluster named `orbital`):**
```bash
kind create cluster --name orbital
kubectl apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/
kubectl wait --for=condition=Ready pod -l app=debug-tools -n orbital-evals --timeout=90s
pnpm -F evals exec vitest run --config vitest.integration.config.ts --reporter=verbose
kind delete cluster --name orbital
```
Expected: `Test Files 2 passed (2)` (Phase 2's own exit-gate spec + this new Phase 3 spec, both now
in the `include` array), all `expect()` assertions above green, `EXIT: 0`.

**Step: Commit**
```bash
git add evals/src/exit-gate-phase3.integration.spec.ts evals/vitest.integration.config.ts evals/package.json pnpm-lock.yaml
git commit -m "test(evals): add Phase 3 real-cluster exit gate proving all 3 accept lines"
```

---

#### P3.8 — Close-out: full workspace verification + `progress.md` (strategy: mvp_first)
> **Exit Criteria:** every command below is run fresh, in order, with output recorded verbatim in
> `progress.md`, matching the exact evidentiary format every prior phase entry uses.

**Step 1: Standard exit gate**
```bash
pnpm install
pnpm typecheck && pnpm lint
CI=true pnpm test
pnpm audit --audit-level=high
```
Expected: EXIT 0 for all four (or documented pre-existing low findings only, per the established
Phase 0/2 precedent).

**Step 2: Dependency-shape check**
```bash
cat packages/orchestrator/package.json | grep -A6 '"dependencies"'
```
Expected: exactly `@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `@orbital/core`,
`@orbital/orbit-workloads` — no unapproved runtime dependency (both `@ai-craft/*` entries are
already project-wide approved per `orbital/CLAUDE.md`'s hard rules; see Constraints Snapshot).

**Step 3: Sibling-repo untouched check**
```bash
(cd ../ai-craft && git status --porcelain)
(cd ../shield && git status --porcelain)
(cd ../pulse && git status --porcelain)
```
Expected: no new dirty paths attributable to this phase (matches Phase 0/1's own recorded pattern).

**Step 4: Real `kind`-cluster exit gate (P3.7's command sequence, re-run fresh for this close-out
entry, not re-trusting P3.7's own recorded output — matches Phase 2's own
"independent verification, run fresh" precedent).**

**Step 5: Write `progress.md` entry** — newest entry on top, following the exact format every prior
entry uses (What was done / Verified commands+results / What's broken or unverified / phase-closed
statement).

**Step 6: Commit**
```bash
git add progress.md
git commit -m "docs: Phase 3 exit-gate verification, orchestrator and delivery complete"
```

---

## Acceptance Checks
- `pnpm -F @orbital/orchestrator run typecheck && ... run lint && ... run test` → EXIT 0 (all unit
  specs from P3.1–P3.6).
- `pnpm install && pnpm typecheck && pnpm lint && CI=true pnpm test && pnpm audit --audit-level=high`
  → EXIT 0 at the whole-workspace level.
- Real `kind`-cluster exit gate (P3.7): `Test Files 2 passed (2)` including the new
  `exit-gate-phase3.integration.spec.ts`'s 3 tests, each asserting one `plan_v1.md` Phase 3 accept
  line literally (delivered count / no-duplicates via `slackStub.received.length === 4` /
  Inconclusive-not-crash / `/metrics`'s `agent_observer_cost_usd_total` line parses to a real
  numeric value `> 0`, not merely containing the metric name string).
- `grep -c "await appendVerdict" packages/orchestrator/src/run.ts` → exactly 1 (the single call site
  for the `Inconclusive` path — proves `run.ts` never has a second, accidental append call site).
- `cat packages/orchestrator/package.json` dependency list → exactly
  `@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `@orbital/core`, `@orbital/orbit-workloads`.
- `cat evals/package.json` dependency list → exactly
  `@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `@orbital/core`, `@orbital/orbit-workloads`,
  `@orbital/orchestrator`, `zod`.

## Risks And Mitigations
| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| A timed-out investigation resolves successfully after `run.ts` already substituted an `Inconclusive` verdict; the real verdict is appended but never delivered by that run. | 2 | 3 | 6 | Documented accepted trade-off (Durable Decision 7); `raceWithTimeout()` prevents this from crashing the process; not fixed this phase — `LLMClient.chat()` has no cancellation contract to fix it with without modifying `@ai-craft/agent-llm`, which is out of scope. |
| `BudgetGate`'s single-`model` cost-rate lookup approximates cost across two different model tiers (local triage vs BYO verdict) sharing one gate. | 2 | 2 | 4 | Documented as an inherited limitation of reused `packages/core` code (Plan-vs-Code Gaps); accept line 3 only requires cost be *reported*, not billing-precise. |
| `instrumentClient`'s `stream()` passthrough is unwrapped (no gate/observability wiring) — currently harmless since no investigation calls `.stream()` (grep-confirmed), but a future investigation that does would silently bypass gating. | 1 | 2 | 2 | Documented in P3.2's implementation comment; not fixed this phase (YAGNI — no current caller). Flagged for a future phase if any investigation ever adopts streaming. |
| A real, non-stub production Slack/webhook endpoint failing mid-run could log a lot of noise if misconfigured. | 2 | 1 | 2 | `deliveryFailures` is returned structurally in `RunResult` (not just logged) so a future caller (scheduler/server) can alert on it; out of scope to build alerting this phase. |
| Concurrent `triggerRun()` calls targeting the same `store` `filePath` (e.g., overlapping schedule tick + manual `triggerRun()` call) inherit `JsonlAuditStore`'s existing one-process-one-instance-per-file advisory-lock limitation. | 1 | 2 | 2 | Pre-existing `packages/core` limitation (documented in `jsonl-store.ts`'s own JSDoc), not introduced or worsened by this phase; `scheduler.ts`'s `RunConfig` is expected to be constructed once and reused, not re-instantiated per tick with a fresh store. |
| `triggerRun()` constructs a fresh `PrometheusExporter` (a bound `node:http` server) on every call and never closes it. `scheduler.ts`'s `setInterval(triggerRun, intervalMs)` therefore leaks one new listening HTTP server per tick indefinitely in a long-running process. | 3 | 3 | 9 | Not fixed this phase (fresh review, accepted as a documented Phase 3 scope limitation): sharing one long-lived exporter across ticks would require `RunConfig`/`triggerRun()` to accept an externally-owned observer instead of constructing one per run — a structural change beyond this revision's 3-blocking-finding scope. A caller running `startScheduler()` in a real long-running process should be aware of this until a later phase addresses it. |
| `computeCost()` silently returns `null` (coalesced to `0`) for any real production model not present in `@ai-craft/agent-observer`'s `PRICE_MAP`/`CORTEX_PRICE_MAP` (e.g. a newly released model id used before the package's price table is updated). | 2 | 2 | 4 | Matches this codebase's existing "report 0/unknown rather than throw" posture for unpriced models (same shape as `BudgetGate`'s own fallback). `registerPrices()` lets an operator register a custom price for a new model without a `packages/core`/`agent-observer` change; out of scope to auto-detect this phase. |
| P3.7's exit gate only tests budget exhaustion via `maxUsdPerRun: 0` (halts before any investigation runs), not exhaustion mid-run after some investigations already succeeded. | 2 | 2 | 4 | Fresh review, accepted: the `plan_v1.md` accept line only requires "ends with an Inconclusive verdict, not a crash," not coverage of every exhaustion point. Documented here as an intentional, known test-coverage gap rather than left unmentioned. |

## Success Criteria
- [ ] All `packages/orchestrator` unit specs pass (P3.1–P3.6).
- [ ] Real `kind`-cluster exit gate passes, proving all 3 `plan_v1.md` Phase 3 accept lines with
      fresh command output.
- [ ] `packages/orchestrator`'s dependency list is exactly `@ai-craft/agent-llm`,
      `@ai-craft/agent-observer`, `@orbital/core`, `@orbital/orbit-workloads` — both `@ai-craft/*`
      entries already project-wide approved per `orbital/CLAUDE.md`'s hard rules; no unapproved
      dependency, no new ADR needed.
- [ ] `evals/package.json`'s dependency list is exactly `@ai-craft/agent-llm`,
      `@ai-craft/agent-observer`, `@orbital/core`, `@orbital/orbit-workloads`,
      `@orbital/orchestrator`, `zod` — no unapproved dependency, no new ADR needed.
- [ ] No file under `packages/core/src/**` or `packages/orbit-workloads/src/**` is modified.
- [ ] `progress.md` has a new, evidence-backed "PHASE 3 COMPLETE" entry.
- [ ] `../ai-craft`, `../shield`, `../pulse` remain untouched.

---

## Relevant Codebase Files

### Patterns to Follow
- `packages/orbit-workloads/package.json` / `tsconfig.json` / `tsup.config.ts` / `vitest.config.ts`
  — exact scaffold template used for P3.0.
- `packages/orbit-workloads/src/investigations/dispatch-and-parse.ts` — this codebase's convention
  for "never let a failure flow through as fake success," mirrored by `run.ts`'s
  `console.error` + typed-reason `Inconclusive` construction.
- `packages/core/src/prometheus-sink.ts` (lines ~77–89) — the `this.ready.catch(...)` unhandled-
  rejection-prevention pattern `raceWithTimeout()` in `run.ts` reuses directly.
- `evals/src/exit-gate.integration.spec.ts` — the exact real-`kind`-cluster wiring template P3.7
  extends (registry construction, stub servers, cleanup, `verifyChain()` assertion).
- `evals/src/stub-servers/local-triage-stub.ts` / `byo-verdict-stub.ts` — the `node:http`
  deterministic-stub-server pattern `fake-slack-stub.ts` (P3.4) follows.
- `packages/orbit-workloads/src/investigations/test-helpers.ts` — precedent for extracting a shared
  test fixture/helper once it is reused across ≥3 spec files (rule of three), followed by P3.5's own
  `test-helpers.ts`.
- `packages/core/src/tools/registry.ts` (`ToolRegistry`'s zero-arg-default constructor) — the
  template for `run.spec.ts`'s `EMPTY_REGISTRY` fixture (a real instance, not a hand-rolled fake).
- `@ai-craft/agent-observer`'s `dist/costs.js`/`dist/core/run-session.js` — read directly (not just
  the `.d.ts` signatures) to find and fix the `.complete()`-has-no-cost-parameter gap; the pattern
  for any future package-boundary bugfix in this codebase.

### Configuration Files
- `tsconfig.base.json` — shared compiler options, unchanged by this phase.
- `eslint.config.js` — `files: ['packages/*/src/**/*.ts']` already covers
  `packages/orchestrator/src/**/*.ts` once real source files exist; no config change needed.
- `pnpm-workspace.yaml` — `packages/*` glob already covers `packages/orchestrator`; no change
  needed.

### Related Documentation
- `docs/plans/2026-09-09-phase-3-orchestrator-delivery-design.md` — the approved design this plan
  implements.
- `plan_v1.md` lines 55–57 — Phase 3's verbatim goal and accept lines.
- `progress.md` — Phase 0/1/2's exact evidentiary entry format to match in P3.8.
- `CLAUDE.md` — hard rules (dependency ADR requirement, read-only agents, evidence-log-append rule,
  package layout table).
