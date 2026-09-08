# Phase 0 — Scaffold and Extractions — Design

## Purpose
Stand up the Orbital pnpm workspace and `packages/core` with the three extraction slices (tool registry/trust, budget/context-gate/compact, audit-log, evaluator/policy-schema/decision-block) ported and owned, wired to `@ai-craft/agent-llm` (model router) and `@ai-craft/agent-observer` (run observer), plus CI and the decision record. This is the first of six phases in `plan_v1.md`; nothing beyond Phase 0 is in scope here.

## Users
Solo builder (David) via Claude Code / craftflow. No end users yet — this is infra scaffolding.

## Success Criteria
- [ ] `pnpm install && pnpm typecheck && pnpm lint && pnpm test` green, including every ported spec
- [ ] `pnpm audit` clean (no high/critical)
- [ ] `packages/core/package.json` runtime deps exactly the allowed list
- [ ] No `workspace:`/`file:` references in any package.json
- [ ] `../ai-craft`, `../shield`, `../pulse` show no new changes introduced by this work
- [ ] `docs/decisions/0001-runtime-and-reuse.md`, `progress.md`, `session-handoff.md` exist and are accurate

## Constraints
- Decisions fixed for v1 (TS/Node 22/pnpm/vitest/tsup, no Nx; in-process tools; Helm-driven policy later) are not reopened.
- Sibling repos are read-only extraction sources — never edited, never referenced via `workspace:`/`file:`.
- Every extracted file's header records source repo, path, and commit hash.

## Out of Scope
- Phases 1-5 of `plan_v1.md` (verdict model, workloads orbit, orchestrator, server/UI/Helm, hardening).
- Creating the private GitHub repo under the `volkz` account — flagged as a follow-up action item in `session-handoff.md`, not attempted in Phase 0.
- Publishing anything back to `ai-craft`/`shield`.

## Approach Chosen
Single approach (this is a bounded scaffold task, not a multi-option design decision) — extract-and-own per `plan_v1.md`'s already-fixed decisions, corrected against verified filesystem/npm facts gathered this session.

## Resolved Ambiguities (from source verification, not user decisions)

1. **`budget.ts`/`context-gate.ts`/`compact.ts` location**: these live at `ai-craft/packages/agent-loop/src/` (root), not under `src/tools/` as the originating doc assumed. Only `registry.ts`/`trust.ts` are under `src/tools/`.
2. **`context-gate.spec.ts` vs `loop.context-gate.spec.ts`**: confirmed via import graph — `context-gate.spec.ts` imports `./context-gate.js` directly and is the correct pair. `loop.context-gate.spec.ts` tests `loop.ts`'s integration with `ContextGate`, which is out of scope (we are not extracting `loop.ts`). Do not port `loop.context-gate.spec.ts`.
3. **`context-gate.ts` has an undeclared transitive dependency**: it imports `CONTEXT_WARN_THRESHOLD` (0.70) and `CONTEXT_CRITICAL_THRESHOLD` (0.90) from `@ai-craft/tokentracker`, which is not in Orbital's allowed dependency list. Resolution: inline these two numeric constants directly in Orbital's ported `context-gate.ts` (own them, note the source in the file header) rather than adding `@ai-craft/tokentracker` as a dependency for two float literals.
4. **`compact.ts` has an undeclared file dependency**: it imports `compressOutput` from `./tools/compress.ts` (plus `compress.spec.ts`), which was not in the original extraction list. This file must be ported alongside `compact.ts` — it has no further dependencies itself (spec only imports vitest).
5. **`policy-schema` extraction has no spec file** — only `index.ts` + `shield-schema.json`. Nothing to port test-wise; Orbital may add its own light coverage if the plan calls for one, but there is no original spec to "keep passing."
6. **shield packages' internal deps**: `evaluator` → `decision-block` → `policy-schema` (all three are being extracted together, so this is self-contained within the extraction — no external `@shieldhq/*` dependency needed). All three currently declare `tslib` as a dependency in their source `package.json` — per the user's instruction to strip anything referencing `tslib`, Orbital's ported versions omit it (no `importHelpers` in Orbital's tsconfig, so no runtime need for it).

## Decision Needing Sign-Off (asked, no response within timeout — proceeding on recommended default, flagged for override)

**`@ai-craft/evals` is not published on npm (404)**, despite the fit-audit assuming it is a pinnable dev dependency. Phase 0 has no actual use for it (planted-incident scoring is Phase 2's concern). Default applied: **omit `@ai-craft/evals` entirely from Phase 0** — no dependency added, no workaround invented. Record the 404 and this decision in `docs/decisions/0001-runtime-and-reuse.md` as an open item to revisit before Phase 2, when `evals` is actually needed. If the user wants a different handling (e.g. vendoring it now, or depending on the local path with an explicit rule exception), that can be corrected before BUILD starts.

## Architecture
```
orbital/
  packages/
    core/
      src/
        tools/registry.ts, trust.ts, compress.ts   (+ specs)
        budget.ts, context-gate.ts, compact.ts       (+ specs)
        audit-log/{types,hash,jsonl-store,logger,evidence}.ts (+ spec)
        policy/{evaluator, policy-schema (+shield-schema.json), decision-block}.ts (+ specs where they exist)
        model-router.ts    (createModelRouter — wraps @ai-craft/agent-llm)
        run-observer.ts    (createRunObserver — wraps @ai-craft/agent-observer + PrometheusExporter)
        registry-denylist.spec.ts  (contract test: empty ToolRegistry vs write-verb denylist)
      package.json  (deps: @ai-craft/agent-llm, @ai-craft/agent-observer, json-canonicalize)
    orbit-workloads/README.md   (stub)
    orchestrator/README.md      (stub)
    server/README.md            (stub)
    ui/README.md                (stub)
  docs/decisions/0001-runtime-and-reuse.md
  .craftflow/state/workflows/{wf}/progress.md, session-handoff.md (or project-tier, per router convention)
  .github/workflows/ci.yml  (typecheck, lint, test, pnpm audit)
```

## Components
- **Extraction ports**: renamed files under `packages/core/src/`, each with a header comment `// Ported from {repo}@{commit}:{path}`.
- **`createModelRouter({ local, byo })`**: thin wrapper over `@ai-craft/agent-llm`'s `LLMClient` — `local` is an OpenAI-compatible `baseUrl` client, `byo` an Anthropic/OpenAI client; on local failure, falls back to `byo` and reports the fallback (via the observer, once wired).
- **`createRunObserver()`**: wraps `@ai-craft/agent-observer`'s `EventBus`/`RunSession` with a `PrometheusExporter` sink attached.
- **Denylist contract test**: enumerates an (empty, for now) `ToolRegistry` against the write-verb denylist; this is the test that Phase 2's real tools must keep passing.

## Data Flow
N/A beyond module wiring — no running service in Phase 0. `createModelRouter`/`createRunObserver` are constructors exercised only by unit tests this phase.

## Error Handling
- Local model endpoint down → `createModelRouter` catches and falls back to `byo`, surfaces the fallback event (observer wiring, tested with a fake local client).
- Extraction spec failures → phase is not done; fix before declaring the exit gate met.

## Testing Strategy
- Every ported `.spec.ts` runs under Orbital's own vitest config and must pass.
- New tests: model-router fallback behavior (fake clients), run-observer Prometheus sink smoke test, denylist contract test.
- `pnpm audit` as the dependency-hygiene gate.

## Questions Resolved
- Q: Which spec pairs with `context-gate.ts`? A: `context-gate.spec.ts` (confirmed via direct import), not `loop.context-gate.spec.ts`.
- Q: Is `zod` needed in Phase 0? A: No schema validation work happens in Phase 0 (that's Phase 1's `Verdict`/`Evidence` zod schemas) — defer `zod` to Phase 1, keep it out of `packages/core/package.json` for now.
- Q: How to handle `@ai-craft/evals` 404? A: Omit from Phase 0 (recommended default, applied after no user response within timeout) — see "Decision Needing Sign-Off" above.
