# Phase 5 (Hardening for a First Design Partner) Design

## Purpose

Ship the last leg of `plan_v1.md`'s v1 scope: make Orbital something a first design partner can actually clone, run, and understand in ten minutes — README, install guide, a one-command demo, and real verdict retention. This is the phase that turns "a working system a team built" into "a working system someone else can pick up."

## Users

A prospective design partner (or the user themselves demoing to one) evaluating Orbital for the first time, with no prior context beyond the README.

## Success Criteria (verbatim from `plan_v1.md` Phase 5 accept line)

- [ ] A fresh machine goes from `git clone` to a live UI showing three verdicts, in under ten minutes, following only the README.

## Constraints

- Same hard rules as every prior phase (`orbital/CLAUDE.md`): TypeScript/Node 22/pnpm workspaces/vitest, no Nx; exact-dependency discipline (any new dependency needs a `docs/decisions/` ADR); never modify `../ai-craft`/`../shield`/`../pulse`; agents stay read-only.
- `demo.sh` follows `../pulse/scripts/demo.sh`'s established shape (read for reference, not copied): colorized step output, prerequisite checks, build/start, health-wait loop with a timeout + log dump on failure, seed/plant step, wait-for-result step, open the UI, print a summary.
- Signed evidence export borrows `../shield/packages/policy-signing`'s shape (sign-artifact/verify-artifact/file-signer/file-verifier/keygen/attest-tool-manifest) for reference only — read, do not import or copy code (the project's own rule: code extracted from `shield` lives in `packages/core` with a real file-header citation, never a live import).

## Decisions Resolved This Session

**1. Signed evidence export — deferred, ADR-documented, not built.**
The plan's own text is conditional ("only if a buyer asks"), and the accept line doesn't test it. Add a `docs/decisions/` ADR recording the intended future shape (borrowing `shield/policy-signing`'s sign/verify/attest pattern) so the decision and its rationale are captured, but no signing code is written this phase.

**2. Verdict retention — real time-based pruning, built now.**
Unlike signed export, this gets a real implementation: a configurable max-age threshold (exposed via `charts/orbital/values.yaml`, e.g. `retention.maxAgeDays`) enforced by pruning evidence-log entries older than the threshold. This needs a concrete design: where does pruning run (orchestrator's own scheduler tick, a separate cron, or `packages/server`?), and how does pruning interact with `JsonlAuditStore`'s append-only, hash-chained design (P4.11's own hardening added `verifyChain()`/`corruptionDetected` — pruning must not silently break chain verification, since removing entries from the middle of a hash chain is a different problem than removing entries from the end). The planner should investigate `packages/core/src/audit-log/jsonl-store.ts`'s real structure before committing to a pruning mechanism, and may need to design chain-segment rotation (e.g. archive-and-restart-chain per retention window) rather than in-place deletion, to keep the "every verdict is appended to the hash-chained evidence log" hard rule meaningful.

## Architecture

- **`README.md`** (repo root, doesn't exist yet): project overview, architecture summary, prerequisites (Docker, `kind`, `helm`, `kubectl`, Node 22, pnpm), install/demo instructions, link to `docs/foundation-v0.1.md` for the product story.
- **`docs/install-guide.md`** (or fold into README if short enough — planner's call): step-by-step manual install path (the thing `demo.sh` automates).
- **`demo.sh`** (repo root or `scripts/demo.sh`, matching `pulse`'s convention): prerequisite checks (docker, kind, helm, kubectl present) → build the 2 Docker images → `kind create cluster` → `kind load docker-image` both → `helm install` → wait for pod Ready (reusing P4.9's readiness-probe work) → apply 3 of the 4 planted incidents (`evals/src/incidents/*.yaml`) → poll `/api/verdicts` until 3 verdicts appear → `kubectl port-forward` + open the UI in a browser → print a summary (verdict count, dashboard URL). Must tear down cleanly or explain how to (`kind delete cluster --name orbital`), and — following this whole project's hard-won safety discipline — must NEVER touch `thaamiru-sandbox` or any other pre-existing cluster (explicit `--name`/`-n` on every command, no bare `kubectl`/`kind`/`helm` invocation that could default to the wrong context).
- **Retention**: a new `charts/orbital/values.yaml` field, a pruning mechanism in `packages/core`'s audit-log layer or a new scheduled task, and an ADR if it needs a new dependency (unlikely — should be doable with existing `fs` + the existing hash-chain primitives).
- **New ADR**: `docs/decisions/0006-signed-evidence-export-deferred.md` (or next available number) documenting the deferral decision from this session.

## Data Flow

`demo.sh` → real `kind` cluster → real Helm install → real planted incidents → real orchestrator investigation → real evidence log (now with retention pruning) → real server API → real browser UI. No new mocking; this phase proves the whole v1 system end-to-end from a stranger's machine, which is why the accept line is a stopwatch test, not a code assertion.

## Error Handling

- `demo.sh` must fail loudly with a clear message and relevant log dump at every step (matching `pulse`'s `die()`/log-dump pattern) — a design partner hitting a silent hang mid-demo is the worst possible first impression.
- Retention pruning must never silently corrupt the evidence log or break `verifyChain()`'s guarantees for the entries that remain.

## Testing Strategy

- `demo.sh` itself IS the accept-line test — run it for real, timed, on a clean cluster state, per this project's own established "run the real thing, don't assume" discipline.
- Retention pruning needs unit tests in `packages/core` (prune-then-verify-chain-still-valid, prune respects the age threshold, prune doesn't remove entries newer than the threshold) plus an integration point in the exit-gate-style testing this project already uses.

## Out of Scope (this phase)

- Signed evidence export implementation (deferred, ADR only).
- Everything already listed in `plan_v1.md`'s own "Out of scope for v1" section: network/identity/posture orbits, applying recommendations, multi-cluster, SaaS control plane, third-party agent hosting, SIEM exporters, PDF reports, SHIELD.md policy authoring.

## Questions Resolved

- Q: Should signed evidence export be built this phase?
  A: No — defer with an ADR documenting the intended future shape, since the plan's own text is conditional and the accept line doesn't test it.
- Q: What should verdict retention be for v1?
  A: Real time-based pruning, built now, with a `values.yaml`-exposed threshold — not just documented as a future knob.
