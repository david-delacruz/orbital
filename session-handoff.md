# Session Handoff — ORBITAL
<!-- Overwrite this file at the end of every session. One screen only. -->

## Resume here
**Phase 0 ("Scaffold and extractions") is fully complete** — all 9 tasks (P0.0–P0.8) done, and the
exit gate (Task P0.8) has passed: `pnpm install && pnpm typecheck && pnpm lint && pnpm test`,
`pnpm audit` (2 low findings only, 0 high/critical), the dependency-list check, the
`workspace:`/`file:` grep, and the 3 sibling-repo `git status --porcelain` checks are all green
and recorded in `progress.md`'s top entry. **Phase 1 (verdict model + evidence chain) requires a
fresh PLAN cycle before any BUILD work starts on it** — do not begin Phase 1 BUILD work from this
handoff alone.

## Active feature
None — between phases. Phase 0 plan: `docs/plans/2026-09-08-plan-phase-0-scaffold-extraction-plan.md`.

## Environment state
- Deps installed: yes (`pnpm install`, workspace + `packages/core`).
- 2 `pnpm patch`es applied (temporary, see Landmines): `@ai-craft/agent-llm@0.1.1`,
  `@ai-craft/agent-observer@0.1.0`.
- Last verified green: `CI=true pnpm -F @orbital/core exec vitest run` -> 14 files, 122/122 tests
  passing (121 real ported/new specs + 1 leftover untracked scratch spec, see Landmines).
  `pnpm typecheck` and `pnpm lint` both exit 0. `pnpm audit --audit-level=high` exit 0 (2 low
  findings remain, accepted/deferred — see `docs/decisions/0001-runtime-and-reuse.md` §11).

## Landmines
- **A private GitHub repo for this project needs to be created under the `volkz` GitHub
  account, not `david-gracia`** — both accounts are already `gh`-authenticated locally.
  Explicitly out of scope for Phase 0 and must not be attempted without being asked.
- `packages/core/src/prometheus-sink.ts` (+ `prometheus-sink.spec.ts`) is a **TEMPORARY**
  extraction — delete both in Phase 1 once `ai-craft` publishes `agent-observer@0.2.0` with a
  native `PrometheusExporter`, and re-check the `AgentRunEvent`/`Sink` type-shape divergence
  (`parent_run_id`, `tool_result_content`, `retry_count`, `insight`) at that time — see
  `docs/decisions/0001-runtime-and-reuse.md` §4–§5.
- The 2 `pnpm patch`es (`@ai-craft/agent-llm`, `@ai-craft/agent-observer`) are temporary
  workarounds for broken npm publishes (each package's `index.js` re-exports a compiled path that
  was never published) — remove both once `ai-craft` republishes working builds. See
  `docs/decisions/0001-runtime-and-reuse.md` §2.
- `evaluator.spec.ts`'s fixture doesn't fully exercise the real threat-matching logic
  (`matched_on: 'none'` short-circuits before `matchesThreat`/`matchPattern`/
  `getMostRestrictiveAction` run) — pre-existing shield test-quality gap, documented, deferred.
- `registry-denylist.spec.ts` runs its first contract test against an empty `ToolRegistry([])`
  and is structurally unable to fail. Phase 2 must rewrite it to construct
  `new ToolRegistry([...realHandlers])` once real read-only K8s tool handlers exist.
- 2 LOW-severity `pnpm audit` findings remain (`ai`, `@ai-sdk/provider-utils`), blocked by
  `@ai-craft/agent-llm`'s own dependency pins (`ai@^4.3.0`, `@ai-sdk/azure@^1.3.0`) — revisit when
  `agent-llm` updates to the `ai@5.x`/`@ai-sdk` v3 generation.
- Leftover untracked scratch file `packages/core/src/__scratch_close_before_ready.spec.ts` should
  be deleted — a repo safety hook has repeatedly blocked automated deletion; needs manual `rm`.
- Leftover scratch clone dir `/tmp/orbital-clean-clone` (outside the repo) should be manually
  deleted — same hook blocked it.

## Last updated
2026-09-09
