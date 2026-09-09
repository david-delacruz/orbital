# 0002 — zod for verdict schema validation

Status: accepted, 2026-09-09.

## Context

Phase 1 (`plan_v1.md`) requires `Verdict`, `Evidence`, `TimelineEntry`, `Checked`, and
`Recommendation` to exist as validated schemas in `packages/core`, so a candidate verdict
object can be checked for shape before it is written through the hash-chained evidence log
(`packages/core/src/audit-log/`), and re-validated on the way back out. `packages/core` has no
runtime schema-validation dependency today (Phase 0's exact dependency list is
`@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `json-canonicalize` — see
`docs/decisions/0001-runtime-and-reuse.md` §1).

## Decision

Add `zod@^4.5.4` (latest published stable release; verified via `npm view zod dist-tags` on
2026-09-09) as a new runtime dependency of `packages/core`. Define one zod schema per verdict
component (`EvidenceSchema`, `TimelineEntrySchema`, `CheckedSchema`, `RecommendationSchema`,
`VerdictSchema`) under `packages/core/src/verdict/`, each exporting its schema plus a
`z.infer<typeof Schema>` type. `^4.5.4` (caret, not exact) is used because zod is a stable,
widely-adopted, semver-disciplined library — unlike `@ai-craft/agent-llm`/`@ai-craft/agent-observer`
(pinned exact in `docs/decisions/0001-runtime-and-reuse.md` §2 specifically because their npm
publishes have been found broken) there is no known reason to distrust zod's patch/minor
releases. This matches the caret treatment already used for `json-canonicalize` in the same
`package.json`.

**Note (discovered at BUILD time, not in the original plan draft):** `pnpm install` reports
unmet peer dependency warnings — `@ai-craft/agent-llm`'s transitive `ai`/`@ai-sdk/*` dependency
tree expects `zod@^3.x`, while `packages/core` now also depends on `zod@^4.5.4` directly. pnpm's
default (non-strict) peer resolution allows both to coexist in the dependency graph without
failing install (`pnpm install` exits 0); this is a warning, not an error, and does not affect
`packages/core`'s own compiled code, which only ever imports the `zod@4.5.4` it declares
directly. No action taken beyond recording it here — if a future phase upgrades
`@ai-craft/agent-llm` or its SDKs to a zod-v4-compatible release, this warning will resolve
itself.

## Rejected alternative

Hand-rolled TypeScript type guards (a `function isVerdict(x: unknown): x is Verdict` per type,
written by hand) and `io-ts` were both considered.

- **Hand-rolled type guards:** rejected because they duplicate the type definition and its
  runtime check by hand for five interlocking schemas, with no single source of truth, no
  composable `.optional()`/`.array()`/`.enum()` combinators, and no structured error reporting
  (`ZodError`) for the "why did this candidate verdict fail validation" case the orchestrator
  (Phase 3) will need. This is strictly more code to write and maintain for the same guarantee.
- **`io-ts`:** rejected because it is not already present anywhere in this project's
  dependency graph (confirmed via `grep -rl "from 'io-ts'"` across `../ai-craft`, `../shield`,
  `../pulse` — zero matches), whereas `zod` already appears as a transitive dependency of
  `@ai-craft/agent-llm` (via the `ai` SDK) — reusing an already-present, already-vetted library
  in the dependency tree is lower-risk than introducing a second, unrelated schema library.
  `io-ts`'s `Either`-based API (`fp-ts`-style) is also a larger conceptual surface for this
  project's TDD style than zod's `.parse()`/`.safeParse()` throw-or-return-typed-result API.

`plan_v1.md`'s Phase 1 section names zod directly as the schema tool for this phase, which
this ADR formalizes as a project dependency decision with its rejected alternatives recorded,
per the project's "any new dependency needs a `docs/decisions/` entry" hard rule.

## Consequences

- **Positive:** one schema definition per type is both the runtime validator and the
  compile-time type (`z.infer`); `ZodError` gives the orchestrator (Phase 3) a structured,
  per-field reason when a candidate verdict is malformed; zod v4's `z.record(keySchema,
  valueSchema)` two-argument form is used for `Evidence.rawFields`, matching the schema shape
  this plan needs.
- **Negative:** `packages/core`'s exact-dependency-list rule
  (`docs/decisions/0001-runtime-and-reuse.md` §1) now has a fourth runtime dependency beyond
  the three Phase 0 established; this is an explicit, planned Phase 1 addition per
  `plan_v1.md` itself, not scope creep. It also introduces a benign zod v3-vs-v4 peer-dependency
  warning (see Decision note above) that Phase 0's dependency set did not have.
- **Alternatives considered:** hand-rolled type guards, `io-ts` (both rejected above).

## Addendum (Phase 2): zod in `packages/orbit-workloads`

Phase 2 (`plan_v1.md`) adds `zod@^4.5.4` directly to `packages/orbit-workloads/package.json`
(see `docs/plans/2026-09-09-plan-phase-2-workloads-orbit-plan.md`, Task P2.0) for
`TriageFindingSchema` (`packages/orbit-workloads/src/model-tier/triage-finding-schema.ts`,
Task P2.7) — the same library, same version range, and same rationale recorded above for
`packages/core`'s `VerdictSchema`/`EvidenceSchema`/etc., just consumed directly by a second,
sibling package rather than transitively through `@orbital/core`. This is recorded as an
addendum rather than a new ADR because the decision itself (why zod, why not hand-rolled
guards or `io-ts`) does not change — only the set of packages depending on it grows. No new
rejected alternative is introduced by this addendum.
