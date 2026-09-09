# Phase 1 — Verdict Model and Evidence Chain — Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task using real TDD (failing test first) —
> unlike most of Phase 0, every file in this phase is genuinely new code, not a port.
> **Design:** `docs/plans/2026-09-09-phase-1-verdict-model-evidence-chain-design.md` (authoritative
> — do not re-derive resolved ambiguities from it). Field source of truth:
> `docs/screens/verdict-detail-fields.md`.
> **Intent contract:** `plan_v1.md` Phase 1 section + "Decisions fixed for v1" (settled, not
> reopened here — including the amended `createModelRouter` fallback line, which this phase does
> not touch).

**Goal:** Define `Verdict`/`Evidence`/`TimelineEntry`/`Checked`/`Recommendation` (including
`Recommendation`'s three `plan_v1.md`-mandated components — action, blast radius, reversibility) as
zod schemas in `packages/core`, wire a validated `Verdict` through the already-built, already-tested
hash-chained `JsonlAuditStore` (Phase 0's "evidence log"), and prove tamper-detection, round-trip
integrity, and full verdict-detail-screen field coverage.

**Architecture:** A new `packages/core/src/verdict/` module: one file per leaf schema
(`evidence.ts`, `timeline-entry.ts`, `checked.ts`, `recommendation.ts`), a composing `verdict.ts`,
a bridging `verdict-log.ts` that maps a validated `Verdict` into the existing `AuditEntryInput`
shape (and back), a shared test fixture, and specs proving unit validity, tamper detection, and
round-trip + field coverage. No file under `packages/core/src/audit-log/` is modified.

**Tech Stack:** TypeScript (strict), Node 22, pnpm workspaces, vitest, zod v4 (new).

**Prerequisites:** Phase 0 complete (commit `30a004b`) — `packages/core`'s `audit-log`
(`JsonlAuditStore`, `AuditLogger`, `exportEvidence`, hash chain) already extracted, tested, and
exported from `packages/core/src/index.ts`.

**Durable Decisions (apply to every later phase, not just Phase 1):**
- `zod@^4.5.4` is now a fourth runtime dependency of `packages/core`, alongside the three fixed in
  Phase 0 (`@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `json-canonicalize`). Recorded in
  `docs/decisions/0002-zod-schema-validation.md`.
- **[CRITICAL NAMING CORRECTION vs. `plan_v1.md`'s prose]** There is no class named `EvidenceLog`
  and no method named `verify()` or `exportEvidence(range)` anywhere in the actual Phase-0-built
  code. The real API is `JsonlAuditStore implements AuditStore` (`append(entry: AuditEntryInput):
  Promise<AuditEntry>`, `read(range?: AuditRange): AsyncIterable<AuditEntry>`, `verifyChain():
  Promise<{valid: boolean; brokenAt?: number}>`) plus a free function `exportEvidence(store,
  control: ComplianceControl, generatedAt): Promise<EvidenceBundle>` that filters by
  `entry.compliance_mapping?.includes(control)` — it does **not** take a range. This plan's every
  later phase (orchestrator, server) must use these exact names, not `plan_v1.md`'s informal
  prose names. See Codebase Reality Check and Plan-vs-Code Gaps below for the full mapping this
  phase builds (`packages/core/src/verdict/verdict-log.ts`).
- `AuditEntryInput` is shaped for tool-call policy decisions (`actor`, `tool`, `args`, `decision`),
  not a generic "append arbitrary JSON" method. Verdicts are carried inside `args.verdict`, with
  fixed sentinel metadata (`tool: 'verdict.append'`, `decision: 'log'`, `actor:
  'orbital-orchestrator'`, `compliance_mapping: ['SOC 2']`) chosen by this plan — see Assumption
  Ledger. Phase 3 (real orchestrator) may refine `actor`/`compliance_mapping` per real investigation
  context; it must not change `tool: 'verdict.append'` without updating `verdict-log.ts`'s reader
  side (`parseVerdictFromEntry`) in the same change.
- A structural-JSON-breaking single-byte mutation of a `JsonlAuditStore` line is silently skipped
  by `read()` (a Phase 0 resilience feature for live log tailing), which makes `verifyChain()`
  report `{valid: true}` vacuously if that was the log's only entry. This is a real, proven gap
  between `plan_v1.md`'s literal "any single-byte mutation ... fails verify()" wording and the
  already-built store — out of scope to fix here (this phase must not touch `audit-log/*.ts`).
  Documented and pinned with a regression test, but **not unilaterally resolved**: per
  `plan_v1.md`'s own rule ("If an accept line cannot be met, the phase stops and the reason goes in
  `docs/decisions/`"), this is an **Open Decision** requiring explicit user/router approval before
  BUILD — see Open Decisions below. The narrowed-scope property test + regression test + ADR
  addendum described in Plan-vs-Code Gaps is this plan's **Recommended Default**, not a settled
  choice.

---

## Human Layer

### Executive Summary
Phase 1 adds five new zod schema files, a fixture, and a bridge module to `packages/core`,
wiring the `Verdict` type through the exact, already-tested `JsonlAuditStore`/`exportEvidence()`
API — not the informal `EvidenceLog.append()`/`exportEvidence(range)` names `plan_v1.md` uses in
prose. No existing file is modified except `packages/core/package.json` (add `zod`) and
`packages/core/src/index.ts` (add one barrel-export line). `RecommendationSchema` now carries all
three components `plan_v1.md` names explicitly ("action, blast radius, reversibility") — a fresh
review found the original draft omitted `reversibility` entirely; it is now a required field (see
Differences From Agreement). Separately, this revision stops short of unilaterally deciding that
the single-byte-mutation accept line can be narrowed: that narrowing is presented as an **Open
Decision** for explicit approval, per `plan_v1.md`'s own phase-stop rule, not a resolved default.

### What I Verified vs What Still Needs Confirmation
- **Confident because:** every field in `docs/screens/verdict-detail-fields.md` (the screen field
  inventory) was cross-checked against the design doc's proposed `VerdictSchema` shape field-by-field
  (see Plan-vs-Code Gaps). Separately — and this is a distinct, higher-authority source, since the
  screen artboard never renders this field — `plan_v1.md` line 48's own Phase 1 prose ("Recommendation
  (action, blast radius, reversibility)") was re-checked against `RecommendationSchema` this revision
  and found to require a third field, `reversibility`, that neither the approved design doc nor the
  original P1.1/P1.2 draft included; it is now added (see Differences From Agreement). The actual
  `AuditStore`/`JsonlAuditStore`/`exportEvidence`/`AuditEntry` signatures were read directly from
  `packages/core/src/audit-log/{types,hash,jsonl-store,logger,evidence,index}.ts` and their existing
  34-test spec file this session — none of `plan_v1.md`'s informal prose names for this API
  (`EvidenceLog`, `.append()` on a class, `.verify()`, `exportEvidence(range)`) exist literally; the
  real names are documented above and used throughout this plan. zod's current published `latest`
  dist-tag is `4.5.4` (verified via `npm view zod dist-tags` this session, not the design doc's
  example `^3.x`). No reusable zod pattern exists in `../ai-craft`/`../shield` worth adapting
  (`grep -rl "from 'zod'"` across both found exactly one trivial MCP tool-input schema in
  `ai-craft/packages/brain/src/server.ts`, not applicable to a verdict schema) — Phase 1 schema code
  is genuinely new, no port-provenance header required.
- **Still needs confirmation:** one blocking item, surfaced explicitly (not silently resolved): the
  single-byte-mutation accept line cannot be met literally against the already-built
  `JsonlAuditStore.read()` for JSON-structure-breaking mutations of a single-entry log. This plan's
  recommended narrowing (property test scoped to syntax-preserving mutations, a named regression
  test pinning the structural-mutation exception, an ADR 0001 addendum) is a Recommended Default
  only — per `plan_v1.md`'s own phase-stop rule, it requires explicit approval before BUILD. See
  Open Decisions. Two other engineering calls were made without a blocking question, per this task's
  explicit instruction to proceed on best judgment where no phase-stop rule applies — both are
  recorded under Assumption Ledger → Inferred, not Open Decisions: (1) the exact `AuditEntryInput`
  mapping for verdicts (`args.verdict`, sentinel `tool`/`actor`/`compliance_mapping`); (2) adding an
  optional `severity` field to `RelatedVerdictSchema` beyond the design doc's literal 5-field list,
  to represent the screen's `severityDot` field (see Differences From Agreement). The `reversibility`
  field's shape (required 3-value enum + optional free-text note) is a third such non-blocking
  engineering call, also recorded under Assumption Ledger → Inferred.
- **Key risks:** the structural-JSON-mutation gap in `JsonlAuditStore.read()`/`verifyChain()`
  (above) is the single highest-value finding of this plan — it is proven with a dedicated,
  clearly-named regression test rather than silently worked around, so a future fix to
  `audit-log/jsonl-store.ts` will visibly break that test and force an intentional decision. It is
  now also correctly gated as an Open Decision rather than presented as already-settled.

### Request Summary
Produce a Phase-1-only execution plan for the `Verdict`/`Evidence`/`TimelineEntry`/`Checked`/
`Recommendation` zod schemas, wired through the existing hash-chained evidence log, satisfying
`plan_v1.md`'s three Phase 1 accept lines.

### Requirements Snapshot
- Zod schemas for `Verdict`, `Evidence`, `TimelineEntry`, `Checked`, `Recommendation` in
  `packages/core`, each exporting a schema + `z.infer` type.
- `RecommendationSchema` includes all three components `plan_v1.md` names explicitly: `action`,
  `blastRadius`, and `reversibility` (the third component is not shown on the approved screen
  artboard, but is required by the intent contract's own Phase 1 prose — see Differences From
  Agreement).
- Every field in `docs/screens/verdict-detail-fields.md` present in the schema or explicitly
  documented as an intentional derivation.
- A validated `Verdict` writable through the real `JsonlAuditStore.append()` and retrievable via
  the real `exportEvidence()`.
- Property test: single-byte mutation of the appended verdict's log line fails `verifyChain()`
  (scoped to syntax-preserving mutations — see Plan-vs-Code Gaps for the documented exception).
- Fixture verdict round-trips `schema -> log -> export -> schema`.
- `docs/decisions/0002-zod-schema-validation.md` naming the rejected alternative for the new `zod`
  dependency.

### Constraints Snapshot
- `packages/core/src/audit-log/{types,hash,jsonl-store,logger,evidence,index}.ts` are not modified
  — Phase 1 only consumes their existing exports.
- Sibling repos (`../ai-craft`, `../shield`, `../pulse`) untouched.
- No Phase 2+ scope (orbits, orchestrator, server, UI).
- `zod` is the only new dependency; no other package added.

### In Scope
- `packages/core/src/verdict/**` (5 schema files + composing `verdict.ts` + `verdict-log.ts` +
  `index.ts` + fixture + specs).
- `packages/core/package.json` (`zod` dependency), `packages/core/src/index.ts` (barrel export).
- `docs/decisions/0002-zod-schema-validation.md` (new).
- An addendum section appended to `docs/decisions/0001-runtime-and-reuse.md` (existing living
  record) documenting the structural-mutation gap finding — additive only, no existing section
  edited or renumbered.

### Out Of Scope
- Generating real verdicts (orchestrator logic) — Phase 3.
- UI rendering — Phase 4.
- `suggestedManifests` real manifest-generation content.
- Fixing `JsonlAuditStore.read()`'s corrupt-line-skip behavior — flagged, not fixed, this phase.
- Deciding whether Phase 3's tool-call audit trail and verdict log share one `JsonlAuditStore`
  file/instance — flagged as a Phase 3 decision.

### Planning Mode
- Plan mode: `execution_plan`
- Verification rigor: `critical_path` (hash-chained evidence-log tamper detection is
  security-sensitive/audit-evidence logic; a property test proving/bounding the tamper-detection
  guarantee is an explicit Phase 1 accept line)

### Open Decisions
- **RESOLVED — approved by the user 2026-09-09.** Accept line 1 narrowing to syntax-preserving
  mutations (with the structural-mutation exception pinned by a named regression test and recorded
  in ADR 0001 §12) is approved. P1.6/P1.9 may proceed on this basis; the paragraph below is kept
  as the record of the tradeoff being accepted, not as a still-open question.
- **Accept line 1 narrowing (requires explicit approval before BUILD).** `plan_v1.md`'s Phase 1
  accept line — "any single-byte mutation of the log fails `verify()`" — cannot be met literally
  against the existing, already-built `JsonlAuditStore.read()`'s corrupt-line-skip behavior for a
  single-entry log: a single-byte mutation that breaks JSON syntax (e.g. corrupting the entry's
  opening `{`) is silently skipped by `read()` (a Phase 0 live-tailing resilience feature), which
  makes `verifyChain()` report `{valid: true}` vacuously rather than `{valid: false}`. **Recommended
  default:** narrow the property test to syntax-preserving mutations (exhaustive over that space),
  pin the structural-mutation exception with a named regression test
  (`verdict-log.spec.ts`'s "KNOWN GAP: ..." test), and document it in an ADR 0001 addendum (§12).
  This is this plan's Recommended Default option, but it constitutes accepting a weaker guarantee
  than the literal accept line states, and needs explicit user approval before BUILD, per
  `plan_v1.md`'s own phase-stop rule ("If an accept line cannot be met, the phase stops and the
  reason goes in `docs/decisions/`"). No better in-scope alternative exists — fixing
  `audit-log/jsonl-store.ts` itself is out of scope for Phase 1 (see Constraints Snapshot /
  Plan-vs-Code Gaps) and is not proposed here. This plan does not treat the Recommended Default as
  already approved; the phase plan (P1.6/P1.9) proceeds on it only once approval is granted.

  (The `AuditEntryInput` mapping, the `severity`-on-`RelatedVerdictSchema` deviation, and the
  `reversibility`-on-`RecommendationSchema` addition are separate, non-blocking engineering calls —
  resolved and recorded under Assumption Ledger / Differences From Agreement, not left open, since
  no `plan_v1.md` accept line is unmet by any of them.)

### Differences From Agreement
- **`RecommendationSchema` gains a required `reversibility` field** (plus an optional
  `reversibilityNote`) beyond the approved design doc's literal `{action, suggestedManifests,
  blastRadius}` 3-field shape (design doc line 57). Justification: `plan_v1.md` line 48 names
  `Recommendation`'s three components explicitly — "Recommendation (action, blast radius,
  reversibility)" — and this field is never rendered on the `Verdict.dc.html` screen artboard
  (`docs/screens/verdict-detail-fields.md`'s Recommendation section has no `reversibility` entry),
  which is why neither the design doc nor this plan's original draft included it; omitting it would
  still silently fail `plan_v1.md`'s own explicit Phase 1 field list, a higher-authority source than
  the screen artboard for this specific field. Shape chosen: `reversibility:
  z.enum(['reversible', 'partially_reversible', 'irreversible'])` (required) plus
  `reversibilityNote: z.string().optional()`, mirroring the existing `confidence`/
  `confidenceRationale` pairing already used elsewhere in `VerdictSchema` (a structured,
  UI-badgeable value plus an optional free-text explanation for the non-trivial case). This was a
  fresh-review finding, not caught in the original draft — see Fresh Review Resolution.
- **`RelatedVerdictSchema` gains an optional `severity` field** beyond the design doc's literal
  `{id, title, orbit, issuedAt, relation}` 5-field list (design doc line 58). Justification:
  `docs/screens/verdict-detail-fields.md`'s "Related" section lists `severityDot` as a field with
  no "derived, not stored" annotation (unlike `timeAgo`, which is explicitly annotated as derived
  from `issuedAt`). Since a related-verdict summary does not embed the full related `Verdict`
  object, `severityDot` cannot be derived from any of the design doc's 5 fields — omitting it would
  silently fail the literal accept criterion "the verdict-detail screen's fields are all present in
  the schema." Adding `severity: SeveritySchema.optional()` (the UI derives the colored dot from
  this value) closes the gap with a one-field, backward-compatible addition to the design's
  proposed shape.
- **The exact `EvidenceLog.append()`/`exportEvidence(range)` names in `plan_v1.md`'s Phase 1 prose
  do not exist.** This plan uses the real names (`JsonlAuditStore.append()`, `.verifyChain()`,
  `exportEvidence(store, control, generatedAt)`) throughout and records the mapping in
  `verdict-log.ts`. This is not a scope change — the accept lines' *intent* (write-through,
  export, tamper-detect) is met exactly — but the literal function names in `plan_v1.md`'s prose
  were never accurate and should not be repeated in later phases' plans without this correction.
- **The single-byte-mutation property test is proposed to be scoped to syntax-preserving
  mutations**, with a separate, explicitly-named test documenting the structural-JSON-mutation
  exception (see Plan-vs-Code Gaps). This is a narrowing of `plan_v1.md`'s literal "any single-byte
  mutation" wording, forced by already-built, out-of-scope-to-modify code. **This narrowing is a
  Recommended Default, not an approved difference** — it is listed under Open Decisions above and
  requires explicit sign-off before BUILD proceeds with it, per `plan_v1.md`'s own phase-stop rule.
  Do not treat this bullet as evidence the narrowing has already been accepted.

### Recommended Defaults
- **Accept line 1 narrowing (unapproved — see Open Decisions):** scope the single-byte-mutation
  property test to syntax-preserving mutations (exhaustive), pin the structural-mutation exception
  with a dedicated named regression test, and record it as ADR 0001 §12. Recommended because no
  better in-scope alternative exists (`audit-log/jsonl-store.ts` is out of scope to modify this
  phase) and this narrowing still covers the realistic majority of tampering (any change to a
  value's content). Remains unapproved until the router/user explicitly signs off.
- `zod@^4.5.4` (caret, matching `json-canonicalize`'s caret treatment) rather than an exact pin —
  zod is a stable, semver-disciplined library, unlike the two `@ai-craft/*` packages pinned exact
  in `docs/decisions/0001` specifically because their npm publishes were found broken.
- Verdict log file path for specs: a fresh `os.tmpdir()`-based temp file per test (mirroring
  `audit-log/index.spec.ts`'s own `beforeEach`/`afterEach` pattern) — no real on-disk verdict log
  path is decided in this phase (that's an orchestrator/Phase 3 wiring concern).
- `reversibility`'s shape: required 3-value enum (`reversible`/`partially_reversible`/
  `irreversible`) plus optional free-text `reversibilityNote`, mirroring the existing
  `confidence`/`confidenceRationale` pairing pattern already in `VerdictSchema`.

---

## Execution Contract Layer

### Codebase Reality Check
- **Verified files / surfaces:** `packages/core/src/audit-log/types.ts` (`AuditEntry`,
  `AuditEntryInput`, `AuditRange`, `AuditStore`, `ComplianceControl`, `EvidenceBundle`),
  `hash.ts` (`computeEntryHash`, `GENESIS_HASH`, JCS canonicalization via `json-canonicalize`),
  `jsonl-store.ts` (`JsonlAuditStore`, its `read()`'s malformed-line skip behavior at the
  `try { entry = JSON.parse(line) } catch { console.warn(...); continue; }` block, its
  `verifyChain()` loop), `logger.ts` (`AuditLogger`), `evidence.ts` (`exportEvidence`), `index.ts`
  (re-export list), and all 34 tests in `index.spec.ts` — all read directly this session, not
  assumed from `plan_v1.md`'s prose or the design doc's architecture sketch.
  `packages/core/src/index.ts`'s current barrel list and `packages/core/package.json`'s current
  `dependencies` (confirmed: no `zod` present, matching Constraint 6 of the task). Root
  `package.json`/`eslint.config.js`/`packages/core/{tsconfig.json,vitest.config.ts}` read to
  confirm project conventions (`moduleResolution: bundler`, `.js`-suffixed relative imports for
  new code — confirmed via `run-observer.ts`'s own import of `./prometheus-sink.js`).
  `docs/decisions/0001-runtime-and-reuse.md` read in full (11 sections) to confirm its own
  self-description as a "living record" safe to append a new section to. `npm view zod dist-tags`
  confirmed `latest: 4.5.4`.
- **Existing patterns / constraints:** new Phase-0 composition files (`model-router.ts`,
  `run-observer.ts`) use `.js`-suffixed relative imports for local files — this phase follows the
  same convention for all new `verdict/*.ts` cross-file imports. `audit-log/index.spec.ts`'s test
  setup pattern (`os.tmpdir()`-based `tmpFile` per test, `afterEach` cleanup of both the file and
  its `.lock` sibling) is the established pattern this phase's new specs reuse.
- **Pressure points / contradictions:** `plan_v1.md`'s Phase 1 prose ("written through
  `EvidenceLog.append()`", "exported with `exportEvidence(range)`", "fails `verify()`") does not
  match any real exported symbol — see Durable Decisions and Differences From Agreement above.
  `AuditEntryInput`'s shape (actor/tool/args/decision) is designed for tool-call policy decisions,
  not generic evidence payloads — this phase bridges the gap via `verdict-log.ts` rather than
  reshaping `AuditEntryInput` (which would require editing the constrained `audit-log/types.ts`).
  `JsonlAuditStore.read()`'s corrupt-line-skip behavior (built for live-tailing resilience in
  Phase 0) directly weakens the literal "any single-byte mutation fails verify()" guarantee for
  JSON-syntax-breaking mutations — proven and documented, not silently patched over.

### Living Spec Reconciliation
- None. No `living-spec` key is declared under any `## Doc Targets` overlay in this project's
  `CLAUDE.md`.

### Plan-vs-Code Gaps
| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| No class named `EvidenceLog`; no `.verify()` method; `exportEvidence()` takes `(store, control: ComplianceControl, generatedAt)`, not a range | `plan_v1.md`'s Phase 1 prose says "written through `EvidenceLog.append()`", "`exportEvidence(range)`", "fails `verify()`" | Literal names in the intent contract don't exist; a builder following the prose literally would search for symbols that aren't there | This plan uses and documents the real names throughout (`JsonlAuditStore.append()`/`.verifyChain()`, `exportEvidence(store, control, generatedAt)`); Durable Decisions section states the correction for later phases |
| `AuditEntryInput` requires `actor`/`tool`/`args`/`decision` — a tool-call-decision shape, not a generic payload field | Every verdict must be "written through" this store | A `Verdict` object has no natural `actor`/`tool`/`decision` — need a deterministic, reversible mapping | `verdict-log.ts`'s `appendVerdict()`/`parseVerdictFromEntry()` embed the verdict in `args.verdict` with fixed sentinel metadata (`tool: 'verdict.append'`, `decision: 'log'`, `actor: 'orbital-orchestrator'`, `compliance_mapping: ['SOC 2']`); documented as Inferred in Assumption Ledger |
| `exportEvidence()` filters by `entry.compliance_mapping?.includes(control)` | Round-trip test needs "export" to return the appended verdict entries | Without a `compliance_mapping`, `exportEvidence()` returns an empty bundle for any control, making a literal round-trip test through `exportEvidence()` impossible | Every verdict-carrying entry is tagged `compliance_mapping: ['SOC 2']` (a generic security-monitoring-evidence tag reasonable for SOC 2's scope) so `exportEvidence(store, 'SOC 2', generatedAt)` returns exactly the appended verdict entries |
| `JsonlAuditStore.read()` silently skips a JSON-syntax-breaking corrupt line (`catch { console.warn(...); continue; }`) | Property test requires "any single-byte mutation ... fails `verify()`" | A single-byte mutation that breaks JSON syntax (e.g. corrupting the opening `{`) causes the only entry to be skipped entirely, so `verifyChain()` returns `{valid: true}` vacuously — this actively contradicts the literal accept-criterion wording | **Open Decision, not resolved here.** Recommended default (P1.6/P1.9): scope the property test to mutations that preserve JSON syntax (string-value-content only, exhaustive over that space) — the strong majority of realistic tampering — with a second, explicitly-named test pinning the structural-mutation exception as a known, currently-accepted gap, plus an ADR 0001 §12 addendum. Per `plan_v1.md`'s phase-stop rule, this narrowing requires explicit approval before BUILD proceeds; see Open Decisions |
| `docs/plans/...-design.md`'s `RelatedVerdictSchema` shape is `{id, title, orbit, issuedAt, relation}` (5 fields, no severity) | `docs/screens/verdict-detail-fields.md`'s Related section lists `severityDot` with no "derived" annotation | Design's literal shape cannot represent `severityDot`; omitting it fails the field-coverage accept line | Add `severity: SeveritySchema.optional()` to `RelatedVerdictSchema` (documented deviation, see Differences From Agreement) |
| `docs/plans/...-design.md`'s `RecommendationSchema` shape is `{action, suggestedManifests, blastRadius}` (3 fields, no reversibility); this plan's original P1.1/P1.2 draft matched that shape exactly | `plan_v1.md` line 48 names Recommendation's three components explicitly: "action, blast radius, reversibility" | Neither the design doc nor the original draft schema represents `reversibility` at all; it is also never rendered on the `Verdict.dc.html` screen artboard (the field-inventory doc has no entry for it), which is why the screen-field cross-check alone did not catch this — a fresh review caught it against `plan_v1.md` directly | Add `reversibility: z.enum(['reversible', 'partially_reversible', 'irreversible'])` (required) + `reversibilityNote: z.string().optional()` to `RecommendationSchema`, mirroring the existing `confidence`/`confidenceRationale` pairing pattern; updated in the schema (P1.1), the fixture (P1.5), `recommendation.spec.ts` (P1.1), and `field-coverage.spec.ts` (P1.8, marked as `plan_v1.md`-sourced rather than screen-sourced) — see Differences From Agreement |

### Assumption Ledger
- **Proven by code:** every `audit-log/*.ts` signature and behavior listed in Codebase Reality
  Check; zod's current `latest` dist-tag (`4.5.4`); the absence of a reusable zod pattern in
  `../ai-craft`/`../shield`; the `.js`-suffixed relative-import convention for new Phase 0 files.
- **Inferred:** the `verdict-log.ts` sentinel mapping (`args.verdict`, `tool: 'verdict.append'`,
  `actor: 'orbital-orchestrator'`, `decision: 'log'`, `compliance_mapping: ['SOC 2']`) — a
  reasonable, centralized, single-call-site bridge, but Phase 3 (real orchestrator) may want a
  richer/dynamic mapping (e.g. `actor` derived from which orchestrator run produced the verdict).
  Not blocking: `parseVerdictFromEntry()` only depends on `tool === 'verdict.append'` and
  `args.verdict`, so Phase 3 can extend `appendVerdict()`'s other fields without breaking readers.
  `VerdictStatusSchema`'s 5 enum values (`Open`, `Investigating`, `Resolved`, `Dismissed`,
  `Inconclusive`) — the screen only shows `Open`; the other 4 are inferred from plausible verdict
  lifecycle states, with `Inconclusive` specifically included because `plan_v1.md`'s Phase 3 accept
  line requires "an `inconclusive` verdict" to exist as a real state a future phase can set.
  `SeveritySchema`'s 4 all-caps values (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) — screen shows only
  `HIGH`; the other 3 are the standard 4-level severity scale, all-caps to match the screen's
  badge rendering of `HIGH`. No duplicate `evidenceSource` field on `TimelineEntrySchema` — the
  screen's "plus its source label" note for `evidenceRef` is served by joining
  `timeline[].evidenceRef` against `evidence[].id` → `evidence[].source` at render time, not by
  storing the source twice. `RecommendationSchema.reversibility`'s 3-value enum
  (`reversible`/`partially_reversible`/`irreversible`) plus optional `reversibilityNote` — a
  reasonable shape for the field `plan_v1.md` names but does not itself define the shape of; chosen
  to mirror the existing `confidence`/`confidenceRationale` structured-value-plus-note pattern
  already in `VerdictSchema` rather than a bare free-text field, since the screen doc gives no
  rendering guidance for it either way.
- **Needs user confirmation:** the single-byte-mutation accept-line narrowing (see Open Decisions)
  is the one blocking item in this plan — it is not resolved here, and BUILD must not proceed on the
  Recommended Default for it without explicit sign-off, per `plan_v1.md`'s phase-stop rule. No other
  item in this ledger is blocking; all other engineering calls were made on best judgment per this
  task's instruction, since no `plan_v1.md` accept line is unmet by any of them.

### Fresh Review Resolution
- **Accepted findings:**
  1. **Missing `reversibility` field.** `plan_v1.md` line 48 names `Recommendation`'s three
     components explicitly ("action, blast radius, reversibility"); `RecommendationSchema` had only
     two of the three. Fixed by adding a required `reversibility` enum + optional
     `reversibilityNote` (see Differences From Agreement and Plan-vs-Code Gaps), updated throughout
     the schema step (P1.1), the composed spec (P1.2), the fixture (P1.5), and the field-coverage
     step (P1.8). The reviewer's incidental note that `packages/core/src/index.ts` exports 8
     modules was also corrected below — it actually has 14 `export *` lines.
  2. **Accept-line narrowing presented as silently settled.** The plan's technical finding and
     recommended scoping for the single-byte-mutation property test were correct and are unchanged,
     but the plan previously marked "Open Decisions: None" and proceeded straight through to a
     completed exit gate. Fixed by moving this item into Open Decisions, framing the narrowing as an
     unapproved Recommended Default throughout (Executive Summary, Differences From Agreement,
     Plan-vs-Code Gaps, Assumption Ledger), per `plan_v1.md`'s own phase-stop rule. No change was
     made to the underlying technical recommendation itself (still the property test scoping +
     regression test + ADR addendum) — only to whether this plan claims it as already decided.
- **Rejected findings:** None — both findings were accepted as valid and fixed as described.

### Current State
- `packages/core/src/index.ts` exports 14 modules via `export *` (corrected from an earlier draft
  of this plan that miscounted 8 — verified directly this revision via `grep -c "^export"
  packages/core/src/index.ts`), none named `verdict`. `packages/core/package.json` `dependencies`:
  `@ai-craft/agent-llm@0.1.1`, `@ai-craft/agent-observer@0.1.0`, `json-canonicalize@^3.0.0` — no
  `zod`. `docs/decisions/` contains only `0001-runtime-and-reuse.md`. No
  `packages/core/src/verdict/` directory exists yet.

### Alternatives
- Not applicable — `execution_plan` mode. The one place a real design choice existed (how to map a
  `Verdict` into `AuditEntryInput`'s tool-call-decision shape) is resolved under Assumption Ledger,
  not left open: the only two live options were "bridge module embedding the verdict in `args`"
  (chosen — zero changes to constrained files) vs. "extend `AuditEntryInput`/`AuditEntry` with a
  new optional `payload` field" (rejected — would require editing `audit-log/types.ts`, explicitly
  out of scope this phase, and would ripple into `hash.ts`'s canonicalization of every existing
  entry shape).

### Drawbacks
- Not applicable — `execution_plan` mode, no RFC-level tradeoff being decided.

### Critical-Path Verification Design
- **Behavior contract:**
  - `VerdictSchema.parse(candidate)` returns a `Verdict` iff every required field is present with
    the correct type/enum membership and `confidence ∈ [0,1]`; otherwise throws `ZodError`.
  - `appendVerdict(store, candidate)` throws `ZodError` before any write occurs if `candidate`
    fails `VerdictSchema.parse()`; on success, the underlying `JsonlAuditStore.append()` call is
    made exactly once with a deterministic mapping (see Plan-vs-Code Gaps table row 2).
  - `parseVerdictFromEntry(entry)` returns the original `Verdict` (deep-equal) for any `entry`
    produced by `appendVerdict()` that has not been tampered with; throws if `entry.tool !==
    'verdict.append'` or if `entry.args.verdict` fails `VerdictSchema.parse()`.
  - `store.verifyChain()` returns `{valid: false, brokenAt: <seq>}` for any log where a single
    character inside a JSON string value's content (not a structural delimiter) has been changed
    from its original value, for every appended-verdict entry tested.
- **Edge-case catalog:**
  - Zod validation: missing required field, wrong type, `confidence` out of `[0,1]` range (test
    `1.5` and `-0.1`), invalid enum member for `severity`/`status`/`orbit`/`tier`/`reversibility`
    (a required field — a missing `reversibility` must fail parse; `reversibilityNote`'s absence
    must not), empty `timeline`/`evidence`/`checked`/`relatedVerdicts` arrays (schema allows empty
    arrays — a verdict may have zero related verdicts; a fixture with a non-empty array proves the
    non-empty path, a `z.array(...)` with no `.min(1)` proves empty is accepted, matching "the
    final orchestrator entry may have no evidence link" — arrays are not required to be non-empty
    anywhere in this schema).
  - `TimelineEntry.evidenceRef` absent (the orchestrator's final correlating entry, per the field
    inventory) — proven directly by the fixture's 3rd timeline entry.
  - `InvestigationStep.actor` absent (the first SLM triage step, per the field inventory) — proven
    by the fixture's 1st step.
  - Byte-mutation: every string-value-content index of the single appended entry's JSON line
    (exhaustive, not sampled); one dedicated test for the structural-mutation exception.
  - Round-trip: a fixture with nested arrays/objects at every level (timeline, evidence, checked,
    relatedVerdicts, investigationTrace.steps) to prove deep-equality survives JSON
    serialize→hash-chain→parse→JSON deserialize→zod-parse, not just flat fields.
- **Provable properties:**
  1. **Parse-idempotence:** `VerdictSchema.parse(VerdictSchema.parse(x))` equals
     `VerdictSchema.parse(x)` for any valid `x` (parsing a already-validated object is a no-op).
  2. **Round-trip preservation:** for the fixture verdict `v`,
     `parseVerdictFromEntry((await exportEvidence(store, 'SOC 2', t)).entries[i])` deep-equals `v`,
     where `i` is that entry's index in the bundle.
  3. **Value-mutation tamper-detection:** for every index `i` in the appended entry's JSON line
     that falls inside a string value's content, mutating the character at `i` to a different
     character and calling `store.verifyChain()` yields `{valid: false}`.
  4. **Documented non-property:** structural-JSON-mutation tamper-detection does **not** hold for
     a single-entry log (proven false by a dedicated test, not silently assumed true).
- **Purity boundary map:** `verdict/{evidence,timeline-entry,checked,recommendation,verdict}.ts`
  are pure (schema definitions, no I/O). `verdict-log.ts`'s `appendVerdict`/`parseVerdictFromEntry`
  are the only impure boundary in this phase — `appendVerdict` calls `store.append()` (which does
  file I/O inside the pre-existing, untouched `JsonlAuditStore`); `parseVerdictFromEntry` is pure
  (takes an already-read `AuditEntry`, returns a `Verdict` or throws). All zod `.parse()` calls are
  pure (referentially transparent, throw-or-return, no I/O).
- **Verification strategy:** unit specs per schema file (valid + invalid fixtures); one composed
  `verdict.spec.ts`; `verdict-log.spec.ts` covering the bridge mapping directly (mock-free, real
  `JsonlAuditStore` against a temp file, matching the existing `audit-log/index.spec.ts` pattern);
  a dedicated property-test spec for byte-mutation (exhaustive over string-value-content indices)
  plus the documented structural-mutation-gap test; a dedicated round-trip spec; a dedicated
  field-coverage spec that mechanically walks every field named in
  `docs/screens/verdict-detail-fields.md`. No new test-only dependency (no `fast-check`) — the
  byte-mutation "property" test is a hand-written exhaustive loop over a well-defined finite index
  set, per the design doc's explicit allowance ("planner to choose, no new dependency beyond what's
  already available unless justified").

### Phase Dependency Map
- **P1.0** (add `zod` dependency + ADR 0002): no file dependency, enables every later task that
  imports `zod`.
- **P1.1** (leaf schemas: `evidence.ts`, `timeline-entry.ts`, `checked.ts`, `recommendation.ts` +
  specs): depends on P1.0, touches 4 independent files (each schema is self-contained), can be
  done in any order internally.
- **P1.2** (`verdict.ts` composing the above + spec): depends on P1.1 (imports all 4 leaf
  schemas).
- **P1.3** (`verdict/index.ts` barrel + wire into `packages/core/src/index.ts`): depends on P1.2.
- **P1.4** (`verdict-log.ts` bridge + spec): depends on P1.3 (imports `Verdict`/`VerdictSchema`
  from the barrel) and reads `packages/core/src/audit-log/types.ts` (`AuditStore`, `AuditEntry`) —
  no file dependency on P0.2/P0.3's other extractions.
- **P1.5** (fixture `__fixtures__/vrd-0142.ts`): depends on P1.2 (must conform to `VerdictSchema`).
- **P1.6** (property test — byte mutation): depends on P1.4, P1.5, and explicit approval of Open
  Decision #1 (the accept-line-1 narrowing) — see Open Decisions.
- **P1.7** (round-trip test): depends on P1.4 and P1.5.
- **P1.8** (field-coverage test): depends on P1.5 and `docs/screens/verdict-detail-fields.md`
  (read-only input, not modified).
- **P1.9** (exit gate: typecheck/lint/test/audit green, ADR 0001 addendum, `progress.md` entry):
  depends on P1.0–P1.8 all complete.

### Phase Plan

- **P1.0 — Add zod dependency and ADR 0002** (strategy: mvp_first): objective: `zod` installed and
  importable in `packages/core`, with the mandatory decision record in place before any schema
  code is written. Files: modify `packages/core/package.json`; create
  `docs/decisions/0002-zod-schema-validation.md`. Dependencies: none. Allowed scope: dependency
  addition + one new decision doc only — no schema code yet. Out-of-scope drift: do not touch
  `audit-log/*.ts` or any other existing file. Expected artifacts: `zod` resolvable via
  `pnpm -F @orbital/core exec node -e "require('zod')"` (or an ESM equivalent import smoke test);
  ADR file present. Required checks: `pnpm install` exits 0; `pnpm -F @orbital/core exec tsc
  --noEmit` still exits 0 (no source uses zod yet, so this just proves the dependency didn't break
  resolution). Checkpoint type: none (AFK). Exit criteria: `cat packages/core/package.json` shows
  `"zod": "^4.5.4"` under `dependencies`; `docs/decisions/0002-zod-schema-validation.md` exists and
  names the rejected alternative.
  1. Edit `packages/core/package.json`, add `"zod": "^4.5.4"` to `dependencies` (alphabetical
     position: after `json-canonicalize`, i.e. last — `@ai-craft/agent-llm`,
     `@ai-craft/agent-observer`, `json-canonicalize`, `zod`).
  2. Run: `pnpm install` — Expected: exits 0, lockfile updated to include `zod@4.5.4` (or the
     latest `4.5.x` patch resolved at install time — record the exact resolved version in
     `progress.md`'s Task P1.0 entry).
  3. Write `docs/decisions/0002-zod-schema-validation.md` with the content specified in this
     plan's Human Layer research (Context/Decision/Rejected alternative/Consequences sections —
     see the full drafted text in this plan's "ADR 0002 content" note below).
  4. Run: `pnpm -F @orbital/core exec tsc --noEmit` — Expected: exit 0 (no new source yet).
  5. Commit: `git add packages/core/package.json pnpm-lock.yaml docs/decisions/0002-zod-schema-validation.md && git commit -m "chore(core): add zod dependency, record ADR 0002"`

  > **ADR 0002 content to write verbatim in step 3** (already fully drafted — do not re-derive):
  > ```markdown
  > # 0002 — zod for verdict schema validation
  >
  > Status: accepted, 2026-09-09.
  >
  > ## Context
  >
  > Phase 1 (`plan_v1.md`) requires `Verdict`, `Evidence`, `TimelineEntry`, `Checked`, and
  > `Recommendation` to exist as validated schemas in `packages/core`, so a candidate verdict
  > object can be checked for shape before it is written through the hash-chained evidence log
  > (`packages/core/src/audit-log/`), and re-validated on the way back out. `packages/core` has no
  > runtime schema-validation dependency today (Phase 0's exact dependency list is
  > `@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `json-canonicalize` — see
  > `docs/decisions/0001-runtime-and-reuse.md` §1).
  >
  > ## Decision
  >
  > Add `zod@^4.5.4` (latest published stable release; verified via `npm view zod dist-tags` on
  > 2026-09-09) as a new runtime dependency of `packages/core`. Define one zod schema per verdict
  > component (`EvidenceSchema`, `TimelineEntrySchema`, `CheckedSchema`, `RecommendationSchema`,
  > `VerdictSchema`) under `packages/core/src/verdict/`, each exporting its schema plus a
  > `z.infer<typeof Schema>` type. `^4.5.4` (caret, not exact) is used because zod is a stable,
  > widely-adopted, semver-disciplined library — unlike `@ai-craft/agent-llm`/`@ai-craft/agent-observer`
  > (pinned exact in `docs/decisions/0001-runtime-and-reuse.md` §2 specifically because their npm
  > publishes have been found broken) there is no known reason to distrust zod's patch/minor
  > releases. This matches the caret treatment already used for `json-canonicalize` in the same
  > `package.json`.
  >
  > ## Rejected alternative
  >
  > Hand-rolled TypeScript type guards (a `function isVerdict(x: unknown): x is Verdict` per type,
  > written by hand) and `io-ts` were both considered.
  >
  > - **Hand-rolled type guards:** rejected because they duplicate the type definition and its
  >   runtime check by hand for five interlocking schemas, with no single source of truth, no
  >   composable `.optional()`/`.array()`/`.enum()` combinators, and no structured error reporting
  >   (`ZodError`) for the "why did this candidate verdict fail validation" case the orchestrator
  >   (Phase 3) will need. This is strictly more code to write and maintain for the same guarantee.
  > - **`io-ts`:** rejected because it is not already present anywhere in this project's
  >   dependency graph (confirmed via `grep -rl "from 'io-ts'"` across `../ai-craft`, `../shield`,
  >   `../pulse` — zero matches), whereas `zod` already appears as a transitive dependency of
  >   `@ai-craft/agent-llm` (via the `ai` SDK) — reusing an already-present, already-vetted library
  >   in the dependency tree is lower-risk than introducing a second, unrelated schema library.
  >   `io-ts`'s `Either`-based API (`fp-ts`-style) is also a larger conceptual surface for this
  >   project's TDD style than zod's `.parse()`/`.safeParse()` throw-or-return-typed-result API.
  >
  > `plan_v1.md`'s Phase 1 section names zod directly as the schema tool for this phase, which
  > this ADR formalizes as a project dependency decision with its rejected alternatives recorded,
  > per the project's "any new dependency needs a `docs/decisions/` entry" hard rule.
  >
  > ## Consequences
  >
  > - **Positive:** one schema definition per type is both the runtime validator and the
  >   compile-time type (`z.infer`); `ZodError` gives the orchestrator (Phase 3) a structured,
  >   per-field reason when a candidate verdict is malformed; zod v4's `z.record(keySchema,
  >   valueSchema)` two-argument form is used for `Evidence.rawFields`, matching the schema shape
  >   this plan needs.
  > - **Negative:** `packages/core`'s exact-dependency-list rule
  >   (`docs/decisions/0001-runtime-and-reuse.md` §1) now has a fourth runtime dependency beyond
  >   the three Phase 0 established; this is an explicit, planned Phase 1 addition per
  >   `plan_v1.md` itself, not scope creep.
  > - **Alternatives considered:** hand-rolled type guards, `io-ts` (both rejected above).
  > ```

- **P1.1 — Leaf schemas** (strategy: incremental): objective: `EvidenceSchema`,
  `TimelineEntrySchema` (+ `OrbitSchema`), `CheckedSchema`, `RecommendationSchema` (+
  `SuggestedManifestSchema`) defined and unit-tested independently. Files: create
  `packages/core/src/verdict/{evidence,evidence.spec,timeline-entry,timeline-entry.spec,checked,checked.spec,recommendation,recommendation.spec}.ts`.
  Dependencies: P1.0. Allowed scope: these 8 files only. Out-of-scope drift: no `verdict.ts`,
  `verdict-log.ts`, `index.ts`, or fixture yet. Expected artifacts: 8 files, 4 spec files green.
  Required checks: `pnpm -F @orbital/core exec vitest run src/verdict/evidence.spec.ts
  src/verdict/timeline-entry.spec.ts src/verdict/checked.spec.ts
  src/verdict/recommendation.spec.ts`; `pnpm -F @orbital/core exec tsc --noEmit`. Checkpoint type:
  none (AFK). Exit criteria: all 4 spec files pass; each schema file exports both a zod schema and
  a `z.infer` type.

  1. Write the failing test `packages/core/src/verdict/evidence.spec.ts`:
     ```typescript
     import { describe, test, expect } from 'vitest';
     import { EvidenceSchema } from './evidence.js';

     describe('EvidenceSchema', () => {
       test('parses a valid evidence item', () => {
         const valid = {
           id: 'E1',
           source: 'Kubernetes audit log',
           timestamp: '2026-09-09T14:02:11.000Z',
           rawFields: { verb: 'create', subresource: 'exec' },
           rawEventRef: 'k8s-audit://prod/2026-09-09T14:02:11.000Z/exec',
         };
         expect(EvidenceSchema.parse(valid)).toEqual(valid);
       });

       test('rejects an evidence item missing rawFields', () => {
         const invalid = { id: 'E1', source: 'x', timestamp: 't', rawEventRef: 'r' };
         expect(() => EvidenceSchema.parse(invalid)).toThrow();
       });

       test('rejects rawFields that is not an object', () => {
         const invalid = { id: 'E1', source: 'x', timestamp: 't', rawFields: 'not-an-object', rawEventRef: 'r' };
         expect(() => EvidenceSchema.parse(invalid)).toThrow();
       });
     });
     ```
  2. Run: `pnpm -F @orbital/core exec vitest run src/verdict/evidence.spec.ts` — Expected: FAIL
     (`Cannot find module './evidence.js'`).
  3. Write `packages/core/src/verdict/evidence.ts`:
     ```typescript
     import { z } from 'zod';

     export const EvidenceSchema = z.object({
       id: z.string(),
       source: z.string(),
       timestamp: z.string(),
       rawFields: z.record(z.string(), z.unknown()),
       rawEventRef: z.string(),
     });
     export type Evidence = z.infer<typeof EvidenceSchema>;
     ```
  4. Run: `pnpm -F @orbital/core exec vitest run src/verdict/evidence.spec.ts` — Expected: PASS (3
     tests).
  5. Commit: `git add packages/core/src/verdict/evidence.ts packages/core/src/verdict/evidence.spec.ts && git commit -m "feat(core): add EvidenceSchema"`
  6. Write the failing test `packages/core/src/verdict/timeline-entry.spec.ts`:
     ```typescript
     import { describe, test, expect } from 'vitest';
     import { TimelineEntrySchema, OrbitSchema } from './timeline-entry.js';

     describe('TimelineEntrySchema', () => {
       test('parses a valid entry with evidenceRef', () => {
         const valid = {
           time: '14:02',
           orbit: 'Identity',
           summary: 'Interactive exec into the pod',
           detail: 'First exec by this user in prod in 90 days.',
           evidenceRef: 'E1',
         };
         expect(TimelineEntrySchema.parse(valid)).toEqual(valid);
       });

       test('parses a valid entry with no evidenceRef (final orchestrator entry)', () => {
         const valid = {
           time: '14:06',
           orbit: 'Orchestrator',
           summary: 'Correlated findings into a verdict',
           detail: 'No new evidence at this step.',
         };
         expect(TimelineEntrySchema.parse(valid)).toEqual(valid);
       });

       test('rejects an orbit not in the fixed 5-value enum', () => {
         const invalid = { time: '14:02', orbit: 'Compute', summary: 's', detail: 'd' };
         expect(() => TimelineEntrySchema.parse(invalid)).toThrow();
       });

       test('OrbitSchema enum has exactly the 5 documented orbits', () => {
         expect(OrbitSchema.options).toEqual(['Identity', 'Workloads', 'Network', 'Posture', 'Orchestrator']);
       });
     });
     ```
  7. Run: `pnpm -F @orbital/core exec vitest run src/verdict/timeline-entry.spec.ts` — Expected:
     FAIL.
  8. Write `packages/core/src/verdict/timeline-entry.ts`:
     ```typescript
     import { z } from 'zod';

     export const OrbitSchema = z.enum(['Identity', 'Workloads', 'Network', 'Posture', 'Orchestrator']);
     export type Orbit = z.infer<typeof OrbitSchema>;

     export const TimelineEntrySchema = z.object({
       time: z.string(),
       orbit: OrbitSchema,
       summary: z.string(),
       detail: z.string(),
       evidenceRef: z.string().optional(),
     });
     export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;
     ```
  9. Run: `pnpm -F @orbital/core exec vitest run src/verdict/timeline-entry.spec.ts` — Expected:
     PASS (4 tests).
  10. Commit: `git add packages/core/src/verdict/timeline-entry.ts packages/core/src/verdict/timeline-entry.spec.ts && git commit -m "feat(core): add TimelineEntrySchema and OrbitSchema"`
  11. Write the failing test `packages/core/src/verdict/checked.spec.ts`:
      ```typescript
      import { describe, test, expect } from 'vitest';
      import { CheckedSchema } from './checked.js';

      describe('CheckedSchema', () => {
        test('parses a reassuring checked item', () => {
          const valid = { claim: 'Image signature verified.', reason: 'Cosign signature valid.', reassuring: true };
          expect(CheckedSchema.parse(valid)).toEqual(valid);
        });

        test('parses an inconclusive (non-reassuring) checked item', () => {
          const valid = { claim: 'Domain not on threat lists.', reason: 'Absence is not reassuring.', reassuring: false };
          expect(CheckedSchema.parse(valid)).toEqual(valid);
        });

        test('rejects a non-boolean reassuring field', () => {
          const invalid = { claim: 'c', reason: 'r', reassuring: 'yes' };
          expect(() => CheckedSchema.parse(invalid)).toThrow();
        });
      });
      ```
  12. Run: `pnpm -F @orbital/core exec vitest run src/verdict/checked.spec.ts` — Expected: FAIL.
  13. Write `packages/core/src/verdict/checked.ts`:
      ```typescript
      import { z } from 'zod';

      export const CheckedSchema = z.object({
        claim: z.string(),
        reason: z.string(),
        reassuring: z.boolean(),
      });
      export type Checked = z.infer<typeof CheckedSchema>;
      ```
  14. Run: `pnpm -F @orbital/core exec vitest run src/verdict/checked.spec.ts` — Expected: PASS (3
      tests).
  15. Commit: `git add packages/core/src/verdict/checked.ts packages/core/src/verdict/checked.spec.ts && git commit -m "feat(core): add CheckedSchema"`
  16. Write the failing test `packages/core/src/verdict/recommendation.spec.ts`:
      ```typescript
      import { describe, test, expect } from 'vitest';
      import { RecommendationSchema } from './recommendation.js';

      describe('RecommendationSchema', () => {
        test('parses a recommendation with an attached manifest and all three plan_v1.md components', () => {
          const valid = {
            action: 'Isolate the pod with an egress NetworkPolicy.',
            suggestedManifests: [{ name: 'isolate.yaml', content: '# manifest' }],
            blastRadius: 'This pod only.',
            reversibility: 'partially_reversible',
            reversibilityNote: 'Isolating the pod is reversible; deleting it is not.',
          };
          expect(RecommendationSchema.parse(valid)).toEqual(valid);
        });

        test('parses a recommendation with zero attached manifests and no reversibilityNote (note is optional)', () => {
          const valid = { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' };
          expect(RecommendationSchema.parse(valid)).toEqual(valid);
        });

        test('rejects a suggestedManifests item missing content', () => {
          const invalid = { action: 'a', suggestedManifests: [{ name: 'x.yaml' }], blastRadius: 'b', reversibility: 'reversible' };
          expect(() => RecommendationSchema.parse(invalid)).toThrow();
        });

        test('rejects a missing reversibility field (plan_v1.md names it as one of Recommendation\'s three required components)', () => {
          const invalid = { action: 'a', suggestedManifests: [], blastRadius: 'b' };
          expect(() => RecommendationSchema.parse(invalid)).toThrow();
        });

        test('rejects an invalid reversibility enum value', () => {
          const invalid = { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'sort-of' };
          expect(() => RecommendationSchema.parse(invalid)).toThrow();
        });
      });
      ```
  17. Run: `pnpm -F @orbital/core exec vitest run src/verdict/recommendation.spec.ts` — Expected:
      FAIL.
  18. Write `packages/core/src/verdict/recommendation.ts`:
      ```typescript
      import { z } from 'zod';

      export const SuggestedManifestSchema = z.object({
        name: z.string(),
        content: z.string(),
      });
      export type SuggestedManifest = z.infer<typeof SuggestedManifestSchema>;

      // plan_v1.md line 48 names Recommendation's three components explicitly:
      // "action, blast radius, reversibility". `reversibility` is required
      // (not shown on the Verdict.dc.html screen artboard, but mandated by
      // the intent contract itself); `reversibilityNote` is an optional
      // free-text explanation, mirroring the confidence/confidenceRationale
      // structured-value-plus-note pairing already used on VerdictSchema.
      export const ReversibilitySchema = z.enum(['reversible', 'partially_reversible', 'irreversible']);
      export type Reversibility = z.infer<typeof ReversibilitySchema>;

      export const RecommendationSchema = z.object({
        action: z.string(),
        suggestedManifests: z.array(SuggestedManifestSchema),
        blastRadius: z.string(),
        reversibility: ReversibilitySchema,
        reversibilityNote: z.string().optional(),
      });
      export type Recommendation = z.infer<typeof RecommendationSchema>;
      ```
  19. Run: `pnpm -F @orbital/core exec vitest run src/verdict/recommendation.spec.ts` — Expected:
      PASS (5 tests).
  20. Commit: `git add packages/core/src/verdict/recommendation.ts packages/core/src/verdict/recommendation.spec.ts && git commit -m "feat(core): add RecommendationSchema"`
  21. Run all 4 together:
      `pnpm -F @orbital/core exec vitest run src/verdict/evidence.spec.ts src/verdict/timeline-entry.spec.ts src/verdict/checked.spec.ts src/verdict/recommendation.spec.ts`
      — Expected: 4 files, 15 tests, all PASS.

- **P1.2 — Compose `VerdictSchema`** (strategy: incremental): objective: `VerdictSchema` composing
  all leaf schemas plus header fields, `AffectedAssetSchema`, `InvestigationTraceSchema`,
  `RelatedVerdictSchema`, and the `orbitsInvolved()` derivation helper. Files: create
  `packages/core/src/verdict/{verdict,verdict.spec}.ts`. Dependencies: P1.1. Allowed scope: this
  file pair only. Out-of-scope drift: no `index.ts`, `verdict-log.ts`, or fixture yet. Expected
  artifacts: `verdict.ts` + spec. Required checks: `pnpm -F @orbital/core exec vitest run
  src/verdict/verdict.spec.ts`; `pnpm -F @orbital/core exec tsc --noEmit`. Checkpoint type: none
  (AFK). Exit criteria: spec passes; `VerdictSchema` includes every field named in this plan's
  Codebase Reality Check / Plan-vs-Code Gaps discussion (header fields, `affectedAsset`,
  `investigationTrace`, `relatedVerdicts` with the deviation `severity` field).
  1. Write the failing test `packages/core/src/verdict/verdict.spec.ts` (abbreviated — full valid
     fixture is introduced in P1.5; this spec proves shape/enum/derivation behavior with minimal
     inline fixtures):
     ```typescript
     import { describe, test, expect } from 'vitest';
     import { VerdictSchema, SeveritySchema, VerdictStatusSchema, orbitsInvolved, type Verdict } from './verdict.js';

     function minimalValidVerdict(): Verdict {
       return {
         id: 'VRD-0001',
         severity: 'HIGH',
         confidence: 0.5,
         confidenceRationale: 'r',
         status: 'Open',
         issuedAt: '2026-09-09T00:00:00.000Z',
         title: 't',
         whatHappened: 'w',
         timeline: [
           { time: '00:00', orbit: 'Identity', summary: 's1', detail: 'd1', evidenceRef: 'E1' },
           { time: '00:01', orbit: 'Orchestrator', summary: 's2', detail: 'd2' },
         ],
         evidence: [{ id: 'E1', source: 'x', timestamp: 't', rawFields: {}, rawEventRef: 'r' }],
         checked: [{ claim: 'c', reason: 'r', reassuring: true }],
         recommendation: { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' },
         affectedAsset: { pod: 'p', namespace: 'n', node: 'nd', image: 'i', serviceAccount: 'sa', owner: 'o' },
         investigationTrace: {
           durationSeconds: 1,
           costEur: 0.01,
           steps: [{ tier: 'SLM', description: 'd' }, { tier: 'LLM', actor: 'Orchestrator', description: 'd2' }],
         },
         relatedVerdicts: [{ id: 'VRD-0000', title: 't2', orbit: 'Identity', severity: 'MEDIUM', issuedAt: '2026-01-01T00:00:00.000Z', relation: 'same user' }],
       };
     }

     describe('VerdictSchema', () => {
       test('parses a minimal valid verdict', () => {
         expect(VerdictSchema.parse(minimalValidVerdict())).toEqual(minimalValidVerdict());
       });

       test('rejects confidence above 1', () => {
         expect(() => VerdictSchema.parse({ ...minimalValidVerdict(), confidence: 1.5 })).toThrow();
       });

       test('rejects confidence below 0', () => {
         expect(() => VerdictSchema.parse({ ...minimalValidVerdict(), confidence: -0.1 })).toThrow();
       });

       test('rejects an invalid severity enum member', () => {
         expect(() => VerdictSchema.parse({ ...minimalValidVerdict(), severity: 'EXTREME' })).toThrow();
       });

       test('accepts an empty relatedVerdicts array', () => {
         expect(VerdictSchema.parse({ ...minimalValidVerdict(), relatedVerdicts: [] }).relatedVerdicts).toEqual([]);
       });

       test('affectedAsset fields are all optional (partial asset still valid)', () => {
         const v = { ...minimalValidVerdict(), affectedAsset: { pod: 'p' } };
         expect(VerdictSchema.parse(v).affectedAsset).toEqual({ pod: 'p' });
       });

       test('SeveritySchema has exactly the 4 documented levels', () => {
         expect(SeveritySchema.options).toEqual(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
       });

       test('VerdictStatusSchema includes Inconclusive (for Phase 3 forward-compat)', () => {
         expect(VerdictStatusSchema.options).toContain('Inconclusive');
       });

       test('orbitsInvolved() returns distinct orbits from the timeline', () => {
         expect(orbitsInvolved(minimalValidVerdict())).toEqual(['Identity', 'Orchestrator']);
       });
     });
     ```
  2. Run: `pnpm -F @orbital/core exec vitest run src/verdict/verdict.spec.ts` — Expected: FAIL
     (`Cannot find module './verdict.js'`).
  3. Write `packages/core/src/verdict/verdict.ts`:
     ```typescript
     import { z } from 'zod';
     import { EvidenceSchema } from './evidence.js';
     import { TimelineEntrySchema, OrbitSchema, type Orbit } from './timeline-entry.js';
     import { CheckedSchema } from './checked.js';
     import { RecommendationSchema } from './recommendation.js';

     export const SeveritySchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
     export type Severity = z.infer<typeof SeveritySchema>;

     export const VerdictStatusSchema = z.enum(['Open', 'Investigating', 'Resolved', 'Dismissed', 'Inconclusive']);
     export type VerdictStatus = z.infer<typeof VerdictStatusSchema>;

     export const AffectedAssetSchema = z.object({
       pod: z.string().optional(),
       namespace: z.string().optional(),
       node: z.string().optional(),
       image: z.string().optional(),
       serviceAccount: z.string().optional(),
       owner: z.string().optional(),
     });
     export type AffectedAsset = z.infer<typeof AffectedAssetSchema>;

     export const InvestigationStepSchema = z.object({
       tier: z.enum(['SLM', 'LLM']),
       actor: z.string().optional(),
       description: z.string(),
     });
     export type InvestigationStep = z.infer<typeof InvestigationStepSchema>;

     export const InvestigationTraceSchema = z.object({
       durationSeconds: z.number(),
       costEur: z.number(),
       steps: z.array(InvestigationStepSchema),
     });
     export type InvestigationTrace = z.infer<typeof InvestigationTraceSchema>;

     // NOTE: `severity` is a deliberate addition beyond the design doc's literal
     // {id, title, orbit, issuedAt, relation} shape — see this plan's
     // "Differences From Agreement" section. It represents the screen's
     // `severityDot` field, which cannot be derived from the other 5 fields.
     export const RelatedVerdictSchema = z.object({
       id: z.string(),
       title: z.string(),
       orbit: OrbitSchema,
       severity: SeveritySchema.optional(),
       issuedAt: z.string(),
       relation: z.string(),
     });
     export type RelatedVerdict = z.infer<typeof RelatedVerdictSchema>;

     export const VerdictSchema = z.object({
       id: z.string(),
       severity: SeveritySchema,
       confidence: z.number().min(0).max(1),
       confidenceRationale: z.string(),
       status: VerdictStatusSchema,
       issuedAt: z.string(),
       title: z.string(),
       whatHappened: z.string(),
       timeline: z.array(TimelineEntrySchema),
       evidence: z.array(EvidenceSchema),
       checked: z.array(CheckedSchema),
       recommendation: RecommendationSchema,
       affectedAsset: AffectedAssetSchema,
       investigationTrace: InvestigationTraceSchema,
       relatedVerdicts: z.array(RelatedVerdictSchema),
     });
     export type Verdict = z.infer<typeof VerdictSchema>;

     /**
      * `orbitsInvolved` is intentionally NOT a stored Verdict field (per the
      * design doc and docs/screens/verdict-detail-fields.md, which both note
      * it is derivable from distinct orbits in `timeline`) — it is a pure
      * helper the server/UI (Phase 4) can call instead of storing a
      * denormalized count.
      */
     export function orbitsInvolved(verdict: Verdict): Orbit[] {
       return Array.from(new Set(verdict.timeline.map((t) => t.orbit)));
     }
     ```
  4. Run: `pnpm -F @orbital/core exec vitest run src/verdict/verdict.spec.ts` — Expected: PASS (9
     tests).
  5. Commit: `git add packages/core/src/verdict/verdict.ts packages/core/src/verdict/verdict.spec.ts && git commit -m "feat(core): add VerdictSchema composing all verdict components"`

- **P1.3 — Barrel exports** (strategy: mvp_first): objective: `packages/core/src/verdict/index.ts`
  re-exports everything; `packages/core/src/index.ts` exports the new module. Files: create
  `packages/core/src/verdict/index.ts`; modify `packages/core/src/index.ts`. Dependencies: P1.2.
  Allowed scope: these 2 files. Out-of-scope drift: none. Expected artifacts: `@orbital/core`
  importers can `import { VerdictSchema, EvidenceSchema, ... } from '@orbital/core'`. Required
  checks: `pnpm -F @orbital/core build && grep -rn "VerdictSchema" packages/core/dist` (proves
  cross-package reachability, mirroring the pattern already used for the denylist symbols in
  `docs/decisions/0001-runtime-and-reuse.md` §9). Checkpoint type: none (AFK). Exit criteria: the
  grep above returns a match; `pnpm -F @orbital/core exec tsc --noEmit` exits 0.
  1. Write `packages/core/src/verdict/index.ts`:
     ```typescript
     export * from './evidence.js';
     export * from './timeline-entry.js';
     export * from './checked.js';
     export * from './recommendation.js';
     export * from './verdict.js';
     ```
  2. Edit `packages/core/src/index.ts`, append at the end:
     ```typescript
     export * from './verdict/index.js';
     ```
  3. Run: `pnpm -F @orbital/core exec tsc --noEmit` — Expected: exit 0.
  4. Run: `pnpm -F @orbital/core build && grep -rn "VerdictSchema" packages/core/dist` — Expected:
     at least one match in `dist/index.js` or `dist/index.d.ts`.
  5. Commit: `git add packages/core/src/verdict/index.ts packages/core/src/index.ts && git commit -m "feat(core): barrel-export verdict schemas from @orbital/core"`

- **P1.4 — Verdict/evidence-log bridge** (strategy: incremental): objective: `appendVerdict()`/
  `parseVerdictFromEntry()` mapping a validated `Verdict` into the real `AuditEntryInput` shape and
  back, without modifying `audit-log/*.ts`. Files: create
  `packages/core/src/verdict/{verdict-log,verdict-log.spec}.ts`. Dependencies: P1.3. Allowed
  scope: these 2 files only; reads (does not modify) `packages/core/src/audit-log/types.ts`.
  Out-of-scope drift: no change to any `audit-log/*.ts` file. Expected artifacts: bridge module +
  spec. Required checks: `pnpm -F @orbital/core exec vitest run src/verdict/verdict-log.spec.ts`;
  `grep -c "export " packages/core/src/audit-log/*.ts` output unchanged before/after this task
  (proves no line was added to any audit-log file). Checkpoint type: none (AFK). Exit criteria:
  spec passes; `appendVerdict`/`parseVerdictFromEntry` round-trip a minimal verdict through a real
  `JsonlAuditStore` in the spec itself (a smaller-scope proof than P1.7's full fixture round-trip,
  which additionally goes through `exportEvidence()`).
  1. Write the failing test `packages/core/src/verdict/verdict-log.spec.ts` (first 3 cases; more
     added in P1.6/P1.7):
     ```typescript
     import * as os from 'os';
     import * as path from 'path';
     import * as fs from 'fs';
     import { beforeEach, afterEach, describe, test, expect } from 'vitest';
     import { JsonlAuditStore } from '../audit-log/jsonl-store.js';
     import { appendVerdict, parseVerdictFromEntry } from './verdict-log.js';
     import type { Verdict } from './verdict.js';

     let tmpFile: string;

     beforeEach(() => {
       tmpFile = path.join(os.tmpdir(), `orbital-verdict-log-test-${Math.random().toString(36).slice(2)}.jsonl`);
     });

     afterEach(() => {
       if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
       if (fs.existsSync(`${tmpFile}.lock`)) fs.unlinkSync(`${tmpFile}.lock`);
     });

     function minimalVerdict(): Verdict {
       return {
         id: 'VRD-0001', severity: 'LOW', confidence: 0.5, confidenceRationale: 'r',
         status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 't', whatHappened: 'w',
         timeline: [], evidence: [], checked: [],
         recommendation: { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' },
         affectedAsset: {}, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
         relatedVerdicts: [],
       };
     }

     describe('appendVerdict / parseVerdictFromEntry', () => {
       test('appendVerdict validates the candidate and writes it through JsonlAuditStore', async () => {
         const store = new JsonlAuditStore(tmpFile);
         const entry = await appendVerdict(store, minimalVerdict());
         expect(entry.seq).toBe(1);
         expect(entry.tool).toBe('verdict.append');
         expect(entry.decision).toBe('log');
         expect(entry.compliance_mapping).toEqual(['SOC 2']);
       });

       test('appendVerdict throws ZodError before writing when the candidate is invalid', async () => {
         const store = new JsonlAuditStore(tmpFile);
         await expect(appendVerdict(store, { ...minimalVerdict(), confidence: 2 })).rejects.toThrow();
         const entries: unknown[] = [];
         for await (const e of store.read()) entries.push(e);
         expect(entries).toHaveLength(0);
       });

       test('parseVerdictFromEntry recovers the original verdict from an appended entry', async () => {
         const store = new JsonlAuditStore(tmpFile);
         const verdict = minimalVerdict();
         const entry = await appendVerdict(store, verdict);
         expect(parseVerdictFromEntry(entry)).toEqual(verdict);
       });

       test('parseVerdictFromEntry throws for a non-verdict entry', () => {
         const notAVerdictEntry = {
           seq: 1, hash: 'h', prevHash: 'p', timestamp: 't', actor: 'a', tool: 'read_pod_logs',
           args: {}, decision: 'allow' as const,
         };
         expect(() => parseVerdictFromEntry(notAVerdictEntry)).toThrow();
       });
     });
     ```
  2. Run: `pnpm -F @orbital/core exec vitest run src/verdict/verdict-log.spec.ts` — Expected: FAIL
     (`Cannot find module './verdict-log.js'`).
  3. Write `packages/core/src/verdict/verdict-log.ts`:
     ```typescript
     import type { AuditEntry, AuditStore, ComplianceControl } from '../audit-log/types.js';
     import { VerdictSchema, type Verdict } from './verdict.js';

     /**
      * `AuditEntryInput` (packages/core/src/audit-log/types.ts) is shaped for
      * tool-call policy decisions (actor/tool/args/decision), not a generic
      * "append arbitrary JSON" method. This module is the ONLY place that
      * bridges a validated Verdict into that shape and back — audit-log/*.ts
      * itself is never modified (see docs/plans/2026-09-09-plan-phase-1-...
      * -plan.md, "Plan-vs-Code Gaps").
      */
     const VERDICT_TOOL = 'verdict.append';
     const VERDICT_ACTOR = 'orbital-orchestrator';
     const VERDICT_COMPLIANCE_MAPPING: ComplianceControl[] = ['SOC 2'];

     export async function appendVerdict(store: AuditStore, candidate: unknown): Promise<AuditEntry> {
       const verdict = VerdictSchema.parse(candidate);
       return store.append({
         timestamp: verdict.issuedAt,
         actor: VERDICT_ACTOR,
         tool: VERDICT_TOOL,
         args: { verdict },
         decision: 'log',
         compliance_mapping: VERDICT_COMPLIANCE_MAPPING,
       });
     }

     export function parseVerdictFromEntry(entry: AuditEntry): Verdict {
       if (entry.tool !== VERDICT_TOOL) {
         throw new Error(`AuditEntry seq=${entry.seq} is not a verdict entry (tool=${entry.tool})`);
       }
       const args = entry.args as { verdict?: unknown };
       return VerdictSchema.parse(args.verdict);
     }
     ```
  4. Run: `pnpm -F @orbital/core exec vitest run src/verdict/verdict-log.spec.ts` — Expected: PASS
     (4 tests).
  5. Run: `git diff --stat packages/core/src/audit-log` — Expected: empty output (no changes to
     any audit-log file).
  6. Commit: `git add packages/core/src/verdict/verdict-log.ts packages/core/src/verdict/verdict-log.spec.ts && git commit -m "feat(core): bridge Verdict schema to JsonlAuditStore via verdict-log.ts"`

- **P1.5 — Fixture verdict (VRD-0142)** (strategy: mvp_first): objective: one canonical,
  schema-valid fixture matching every field in `docs/screens/verdict-detail-fields.md`'s `VRD-0142`
  example, reused by P1.6/P1.7/P1.8. Files: create
  `packages/core/src/verdict/__fixtures__/vrd-0142.ts`. Dependencies: P1.2. Allowed scope: this one
  file. Out-of-scope drift: none. Expected artifacts: fixture file exporting `vrd0142Fixture:
  Verdict`. Required checks: a one-off inline assertion (folded into this task, not a separate
  spec file) that `VerdictSchema.parse(vrd0142Fixture)` does not throw. Checkpoint type: none
  (AFK). Exit criteria: the fixture parses cleanly and contains a non-empty value (or a documented
  intentional absence, per the field-inventory notes) for every field enumerated in
  `docs/screens/verdict-detail-fields.md`.
  1. Write `packages/core/src/verdict/__fixtures__/vrd-0142.ts`:
     ```typescript
     import type { Verdict } from '../verdict.js';

     // Matches docs/screens/verdict-detail-fields.md's VRD-0142 example field-for-field.
     export const vrd0142Fixture: Verdict = {
       id: 'VRD-0142',
       severity: 'HIGH',
       confidence: 0.86,
       confidenceRationale:
         'Three independent orbits agree and the sequence matches a known pattern. Held back from 0.9+ because the destination domain has no external reputation yet and the user has not been contacted.',
       status: 'Open',
       issuedAt: '2026-09-09T14:06:00.000Z',
       title: 'Possible compromise of pod `payments-api-7d9f` in `prod`',
       whatHappened:
         "An interactive shell was opened into payments-api-7d9f by a user who has never exec'd into prod, followed by an unrecognized outbound connection to a domain with no baseline.",
       timeline: [
         {
           time: '14:02',
           orbit: 'Identity',
           summary: 'Interactive `exec` into the pod by `jsmith@...`',
           detail: 'First exec by this user in `prod` in 90 days. Previous 14 execs were all in `staging`.',
           evidenceRef: 'E1',
         },
         {
           time: '14:03',
           orbit: 'Network',
           summary: 'Outbound connection to a never-seen domain',
           detail: 'DNS lookup and egress flow to a destination with no prior baseline for this workload.',
           evidenceRef: 'E2',
         },
         {
           time: '14:06',
           orbit: 'Orchestrator',
           summary: 'Correlated identity and network findings into a single verdict',
           // no evidenceRef -- the final orchestrator correlating entry has none
           detail: 'No new evidence collected at this step; this entry summarizes the correlation itself.',
         },
       ],
       evidence: [
         {
           id: 'E1',
           source: 'Kubernetes audit log',
           timestamp: '2026-09-09T14:02:11.000Z',
           rawFields: { verb: 'create', subresource: 'exec', user: 'jsmith@...', namespace: 'prod', pod: 'payments-api-7d9f' },
           rawEventRef: 'k8s-audit://prod/2026-09-09T14:02:11.000Z/exec',
         },
         {
           id: 'E2',
           source: 'Hubble flow + DNS',
           timestamp: '2026-09-09T14:03:02.000Z',
           rawFields: { srcPod: 'payments-api-7d9f', dstDomain: 'unseen-domain.example', dstPort: 443, protocol: 'TCP' },
           rawEventRef: 'hubble://flows/2026-09-09T14:03:02.000Z',
         },
       ],
       checked: [
         {
           claim: 'Image signature verified.',
           reason: "Cosign signature valid; digest matches this morning's deployment `payments-api-7d9f`.",
           reassuring: true,
         },
         {
           claim: 'Domain not on threat lists.',
           reason: 'The absence is not reassuring -- newly registered domains are rarely on threat lists yet.',
           reassuring: false,
         },
       ],
       recommendation: {
         action:
           "Isolate the pod with an egress `NetworkPolicy`, capture its filesystem for forensics, then delete it and let the Deployment replace it. Rotate the `payments-api` service account token and ask `jsmith@...` to confirm the session.",
         suggestedManifests: [
           { name: 'isolate-payments-api-7d9f-networkpolicy.yaml', content: '# NetworkPolicy manifest content placeholder' },
         ],
         blastRadius: 'This pod only. Service account can read `ConfigMaps` in `prod`, no Secrets. Two sibling replicas unaffected.',
         reversibility: 'partially_reversible',
         reversibilityNote:
           'Isolating the pod with a NetworkPolicy and rotating the service account token are both reversible. Deleting the pod is not -- its ephemeral filesystem is gone once the forensic capture step completes and the Deployment replaces it.',
       },
       affectedAsset: {
         pod: 'payments-api-7d9f',
         namespace: 'prod',
         node: 'node-12',
         image: 'registry.example/payments-api@sha256:abc123',
         serviceAccount: 'payments-api',
         owner: 'payments-team',
       },
       investigationTrace: {
         durationSeconds: 41,
         costEur: 0.31,
         steps: [
           { tier: 'SLM', description: 'Triaged anomaly against workload and identity baselines.' },
           { tier: 'LLM', actor: 'Orchestrator', description: 'Correlated Identity and Network findings and drafted the verdict.' },
         ],
       },
       relatedVerdicts: [
         {
           id: 'VRD-0141',
           title: 'Unusual exec pattern flagged for `jsmith@...`',
           orbit: 'Identity',
           severity: 'MEDIUM',
           issuedAt: '2026-09-08T09:12:00.000Z',
           relation: 'same user',
         },
       ],
     };
     ```
  2. Run (inline check, no new spec file):
     `pnpm -F @orbital/core exec node --input-type=module -e "import { VerdictSchema } from './packages/core/dist/index.js'; import { vrd0142Fixture } from './packages/core/dist/verdict/__fixtures__/vrd-0142.js'; VerdictSchema.parse(vrd0142Fixture); console.log('OK');"`
     — if `dist/` is stale, instead add a temporary one-line assertion at the top of
     `packages/core/src/verdict/verdict-log.spec.ts` (`VerdictSchema.parse(vrd0142Fixture)` inside
     a `test('fixture is schema-valid', ...)`) and run
     `pnpm -F @orbital/core exec vitest run src/verdict/verdict-log.spec.ts` — Expected: no throw.
  3. Commit: `git add packages/core/src/verdict/__fixtures__/vrd-0142.ts && git commit -m "test(core): add VRD-0142 fixture matching the verdict-detail screen"`

- **P1.6 — Property test: single-byte mutation** (strategy: mvp_first): **gated on Open Decision #1
  (see Open Decisions) being approved before this task starts** — the scoping below implements the
  Recommended Default, not a decision this plan makes unilaterally; if the router/user rejects the
  default, BUILD must stop before this task and return to PLAN for a different approach.
  Objective: prove tamper-detection for every syntax-preserving single-byte mutation of an appended
  verdict's log line, and separately pin the documented structural-mutation exception. Files:
  modify
  `packages/core/src/verdict/verdict-log.spec.ts` (add tests; do not remove P1.4's tests).
  Dependencies: P1.4, P1.5, approval of Open Decision #1. Allowed scope: this one spec file.
  Out-of-scope drift: no change to
  `verdict-log.ts` or `audit-log/*.ts`. Expected artifacts: exhaustive mutation coverage over the
  fixture's serialized entry line. Required checks: `pnpm -F @orbital/core exec vitest run
  src/verdict/verdict-log.spec.ts`. Checkpoint type: none (AFK). Exit criteria: the exhaustive
  loop test passes for every index tested (at least one assertion per string-value-content index,
  not a fixed small sample); the structural-mutation exception test passes and is clearly
  commented as documenting a known, currently-accepted gap.
  1. Add to `packages/core/src/verdict/verdict-log.spec.ts` (new `import * as fs from 'fs'` already
     present from P1.4; add `import { vrd0142Fixture } from './__fixtures__/vrd-0142.js';`):
     ```typescript
     /**
      * Returns every index in `line` (a single serialized AuditEntry JSON
      * line) that falls strictly inside a JSON string value's content --
      * i.e. not the delimiting quotes and not any structural character
      * ({ } [ ] : ,). Mutating any index in this set is guaranteed to keep
      * the line syntactically parseable JSON (JSON string content accepts
      * any character except an unescaped `"` or `\`), so tamper-detection
      * can be exercised without the mutation being accidentally absorbed by
      * JsonlAuditStore.read()'s corrupt-line-skip behavior.
      */
     function stringValueContentIndices(line: string): number[] {
       const indices: number[] = [];
       let inString = false;
       let escaped = false;
       for (let i = 0; i < line.length; i++) {
         const ch = line[i];
         if (inString) {
           if (escaped) {
             escaped = false;
           } else if (ch === '\\') {
             escaped = true;
           } else if (ch === '"') {
             inString = false;
           } else {
             indices.push(i);
           }
         } else if (ch === '"') {
           inString = true;
         }
       }
       return indices;
     }

     function mutateChar(ch: string): string {
       if (ch >= '0' && ch <= '9') return ch === '0' ? '1' : '0';
       if (ch >= 'a' && ch <= 'z') return ch === 'a' ? 'b' : 'a';
       if (ch >= 'A' && ch <= 'Z') return ch === 'A' ? 'B' : 'A';
       return ch === '_' ? '-' : '_';
     }

     describe('single-byte mutation tamper-detection (plan_v1.md Phase 1 accept line)', () => {
       test('every syntax-preserving single-byte mutation of the appended verdict line fails verifyChain()', async () => {
         const store = new JsonlAuditStore(tmpFile);
         await appendVerdict(store, vrd0142Fixture);

         const original = fs.readFileSync(tmpFile, 'utf8');
         const line = original.split('\n').filter((l) => l.trim())[0];
         const indices = stringValueContentIndices(line);
         expect(indices.length).toBeGreaterThan(50); // sanity: the fixture is not trivially short

         for (const i of indices) {
           const mutatedLine = line.slice(0, i) + mutateChar(line[i]) + line.slice(i + 1);
           fs.writeFileSync(tmpFile, mutatedLine + '\n', 'utf8');
           const result = await store.verifyChain();
           expect(result.valid).toBe(false);
         }

         // Restore untampered content and prove the store is valid again.
         fs.writeFileSync(tmpFile, original, 'utf8');
         expect((await store.verifyChain()).valid).toBe(true);
       });

       test('KNOWN GAP: a structural-JSON-breaking single-byte mutation is skipped by read(), not flagged as invalid', async () => {
         const store = new JsonlAuditStore(tmpFile);
         await appendVerdict(store, vrd0142Fixture);

         const original = fs.readFileSync(tmpFile, 'utf8');
         const line = original.split('\n').filter((l) => l.trim())[0];
         // Corrupt the JSON object's opening brace -- always the first character.
         const corrupted = 'X' + line.slice(1);
         fs.writeFileSync(tmpFile, corrupted + '\n', 'utf8');

         const result = await store.verifyChain();
         // Documents current JsonlAuditStore behavior (packages/core/src/audit-log/jsonl-store.ts,
         // read()'s try/catch around JSON.parse): an unparseable line is silently skipped, a
         // Phase 0 resilience feature for live log tailing. For a single-entry log, this makes
         // verifyChain() report {valid: true} vacuously rather than {valid: false}. This is a
         // documented, currently-accepted gap -- audit-log/jsonl-store.ts is out of scope to
         // modify in Phase 1. See docs/plans/2026-09-09-plan-phase-1-verdict-model-evidence-chain-plan.md,
         // "Plan-vs-Code Gaps", and the addendum in docs/decisions/0001-runtime-and-reuse.md.
         // If a future phase changes this behavior, this assertion is EXPECTED to start failing
         // -- update it deliberately rather than deleting it silently.
         expect(result.valid).toBe(true);
       });
     });
     ```
  2. Run: `pnpm -F @orbital/core exec vitest run src/verdict/verdict-log.spec.ts` — Expected: all
     tests PASS (the exhaustive loop should report well over 50 assertions, all `false`).
  3. Commit: `git add packages/core/src/verdict/verdict-log.spec.ts && git commit -m "test(core): prove single-byte tamper detection + document structural-mutation gap"`

- **P1.7 — Round-trip test: schema -> log -> export -> schema** (strategy: mvp_first): objective:
  the fixture verdict survives `VerdictSchema.parse` → `appendVerdict` → `exportEvidence` →
  `parseVerdictFromEntry` with a deep-equal result. Files: modify
  `packages/core/src/verdict/verdict-log.spec.ts` (add test). Dependencies: P1.4, P1.5. Allowed
  scope: this spec file. Out-of-scope drift: none. Expected artifacts: passing round-trip test.
  Required checks: `pnpm -F @orbital/core exec vitest run src/verdict/verdict-log.spec.ts`.
  Checkpoint type: none (AFK). Exit criteria: the round-trip test passes and calls the real
  `exportEvidence` function (not a workaround via raw `store.read()`), proving `plan_v1.md`'s
  accept line using the actual, already-built evidence-export code path.
  1. Add to `packages/core/src/verdict/verdict-log.spec.ts` (add `import { exportEvidence } from
     '../audit-log/evidence.js';`):
     ```typescript
     describe('fixture verdict round-trip: schema -> log -> export -> schema', () => {
       test('VRD-0142 fixture survives parse -> append -> exportEvidence -> parse unchanged', async () => {
         const store = new JsonlAuditStore(tmpFile);
         const parsed = VerdictSchema.parse(vrd0142Fixture);
         await appendVerdict(store, parsed);

         const bundle = await exportEvidence(store, 'SOC 2', '2026-09-09T15:00:00.000Z');
         expect(bundle.entries).toHaveLength(1);

         const roundTripped = parseVerdictFromEntry(bundle.entries[0]);
         expect(roundTripped).toEqual(parsed);
       });

       test('a non-verdict entry with a different compliance control is excluded from the SOC 2 bundle', async () => {
         const store = new JsonlAuditStore(tmpFile);
         await appendVerdict(store, vrd0142Fixture);
         await store.append({
           timestamp: '2026-09-09T15:01:00.000Z', actor: 'gateway', tool: 'read_pod_logs',
           args: {}, decision: 'allow', compliance_mapping: ['PCI-DSS'],
         });

         const bundle = await exportEvidence(store, 'SOC 2', '2026-09-09T15:00:00.000Z');
         expect(bundle.entries).toHaveLength(1);
         expect(bundle.entries[0].tool).toBe('verdict.append');
       });
     });
     ```
     (Add `VerdictSchema` to the existing `./verdict.js` import line at the top of the file.)
  2. Run: `pnpm -F @orbital/core exec vitest run src/verdict/verdict-log.spec.ts` — Expected: all
     tests PASS.
  3. Commit: `git add packages/core/src/verdict/verdict-log.spec.ts && git commit -m "test(core): prove fixture verdict round-trips through the real exportEvidence()"`

- **P1.8 — Field-coverage check** (strategy: mvp_first): objective: mechanically prove every field
  in `docs/screens/verdict-detail-fields.md` is present in the schema/fixture, or is explicitly
  documented as an intentional derivation — plus the two `recommendation.reversibility*` fields
  that `plan_v1.md` itself mandates but the screen doc never renders (see Plan-vs-Code Gaps).
  Files: create `packages/core/src/verdict/field-coverage.spec.ts`. Dependencies: P1.5 (fixture).
  Allowed scope: this one new spec file (read-only against `docs/screens/verdict-detail-fields.md`
  and `plan_v1.md` — neither file is modified). Out-of-scope drift: none. Expected artifacts: one
  spec file with one test per screen field plus one test per `plan_v1.md`-sourced field. Required
  checks: `pnpm -F @orbital/core exec vitest run src/verdict/field-coverage.spec.ts`. Checkpoint
  type: none (AFK). Exit criteria: every field enumerated in `docs/screens/verdict-detail-fields.md`
  (Header, Timeline, Evidence, Checked, Recommendation, Affected asset, Investigation trace,
  Related) has a passing coverage test, AND `recommendation.reversibility`/`reversibilityNote`
  (marked `source: 'plan_v1.md'`, not screen-sourced) also has a passing coverage test.
  1. Write `packages/core/src/verdict/field-coverage.spec.ts`:
     ```typescript
     import { describe, test, expect } from 'vitest';
     import { vrd0142Fixture } from './__fixtures__/vrd-0142.js';
     import { orbitsInvolved } from './verdict.js';

     // Mirrors every field enumerated in docs/screens/verdict-detail-fields.md,
     // PLUS the two `recommendation.reversibility*` fields below, which are
     // NOT on that screen doc (the Verdict.dc.html artboard never renders
     // reversibility) but ARE mandated directly by plan_v1.md line 48's own
     // Phase 1 prose ("Recommendation (action, blast radius, reversibility)")
     // -- a higher-authority source than the screen artboard for this one
     // field. Those two rows are marked `source: 'plan_v1.md'`; all other
     // rows are screen-doc-sourced (the default, unmarked).
     // `path` is a dot-path into vrd0142Fixture; `derived` is set for fields
     // intentionally NOT stored (computed at render/query time) -- each such
     // entry names exactly what they are derived from, per the field-inventory
     // doc's own "derived, not stored" notes.
     const SCREEN_FIELDS: Array<{ field: string; path?: string; derived?: string; source?: 'plan_v1.md' }> = [
       { field: 'header.id', path: 'id' },
       { field: 'header.severity', path: 'severity' },
       { field: 'header.confidence', path: 'confidence' },
       { field: 'header.confidenceRationale', path: 'confidenceRationale' },
       { field: 'header.status', path: 'status' },
       { field: 'header.issuedAt', path: 'issuedAt' },
       { field: 'header.orbitsInvolved', derived: 'orbitsInvolved(verdict) -- distinct orbits in timeline' },
       { field: 'header.title', path: 'title' },
       { field: 'header.whatHappened', path: 'whatHappened' },
       { field: 'timeline[].time', path: 'timeline.0.time' },
       { field: 'timeline[].orbit', path: 'timeline.0.orbit' },
       { field: 'timeline[].summary', path: 'timeline.0.summary' },
       { field: 'timeline[].detail', path: 'timeline.0.detail' },
       { field: 'timeline[].evidenceRef', path: 'timeline.0.evidenceRef' },
       { field: 'timeline[].evidenceRef source label (joined via evidence[].id)', derived: 'evidence.find(e => e.id === entry.evidenceRef).source' },
       { field: 'evidence[].id', path: 'evidence.0.id' },
       { field: 'evidence[].source', path: 'evidence.0.source' },
       { field: 'evidence[].timestamp', path: 'evidence.0.timestamp' },
       { field: 'evidence[].rawFields', path: 'evidence.0.rawFields' },
       { field: 'evidence[].raw event link', path: 'evidence.0.rawEventRef' },
       { field: 'checked[].claim', path: 'checked.0.claim' },
       { field: 'checked[].reason', path: 'checked.0.reason' },
       { field: 'checked[].reassuring', path: 'checked.0.reassuring' },
       { field: 'recommendation.action', path: 'recommendation.action' },
       { field: 'recommendation.suggestedManifests', path: 'recommendation.suggestedManifests' },
       { field: 'recommendation.blastRadius', path: 'recommendation.blastRadius' },
       { field: 'recommendation.reversibility', path: 'recommendation.reversibility', source: 'plan_v1.md' },
       { field: 'recommendation.reversibilityNote', path: 'recommendation.reversibilityNote', source: 'plan_v1.md' },
       { field: 'affectedAsset.pod', path: 'affectedAsset.pod' },
       { field: 'affectedAsset.namespace', path: 'affectedAsset.namespace' },
       { field: 'affectedAsset.node', path: 'affectedAsset.node' },
       { field: 'affectedAsset.image', path: 'affectedAsset.image' },
       { field: 'affectedAsset.service acct (serviceAccount)', path: 'affectedAsset.serviceAccount' },
       { field: 'affectedAsset.owner', path: 'affectedAsset.owner' },
       { field: 'investigationTrace.durationSeconds', path: 'investigationTrace.durationSeconds' },
       { field: 'investigationTrace.costEur', path: 'investigationTrace.costEur' },
       { field: 'investigationTrace.steps[].tier', path: 'investigationTrace.steps.0.tier' },
       { field: 'investigationTrace.steps[].actor', path: 'investigationTrace.steps.1.actor' },
       { field: 'investigationTrace.steps[].description', path: 'investigationTrace.steps.0.description' },
       { field: 'related[].title', path: 'relatedVerdicts.0.title' },
       { field: 'related[].id', path: 'relatedVerdicts.0.id' },
       { field: 'related[].orbit', path: 'relatedVerdicts.0.orbit' },
       { field: 'related[].severityDot', path: 'relatedVerdicts.0.severity' },
       { field: 'related[].timeAgo', derived: 'relatedVerdicts[].issuedAt -- UI computes relative time at render' },
       { field: 'related[].relation', path: 'relatedVerdicts.0.relation' },
     ];

     function getByPath(obj: unknown, path: string): unknown {
       return path.split('.').reduce<unknown>((acc, key) => {
         if (acc === null || acc === undefined) return undefined;
         return (acc as Record<string, unknown>)[key];
       }, obj);
     }

     describe('verdict-detail screen field coverage (docs/screens/verdict-detail-fields.md) + plan_v1.md-mandated fields', () => {
       for (const entry of SCREEN_FIELDS) {
         const sourceLabel = entry.source === 'plan_v1.md' ? ' [plan_v1.md-sourced, not on screen]' : '';
         test(`covers: ${entry.field}${sourceLabel}`, () => {
           if (entry.derived) {
             expect(entry.derived.length).toBeGreaterThan(0);
             return;
           }
           const value = getByPath(vrd0142Fixture, entry.path!);
           expect(value).not.toBeUndefined();
         });
       }

       test('orbitsInvolved() is derivable from the fixture and non-empty', () => {
         expect(orbitsInvolved(vrd0142Fixture).length).toBeGreaterThan(0);
       });
     });
     ```
  2. Run: `pnpm -F @orbital/core exec vitest run src/verdict/field-coverage.spec.ts` — Expected:
     all tests PASS (one per row in `SCREEN_FIELDS`, including the two `plan_v1.md`-sourced
     `recommendation.reversibility`/`reversibilityNote` rows, plus the `orbitsInvolved` test).
  3. Commit: `git add packages/core/src/verdict/field-coverage.spec.ts && git commit -m "test(core): mechanically verify verdict-detail screen field coverage"`

- **P1.9 — Exit gate** (strategy: mvp_first): objective: whole-repo green, ADR 0001 addendum
  recorded, `progress.md` updated. Files: append a new numbered section to
  `docs/decisions/0001-runtime-and-reuse.md` (additive only); create/update repo-root
  `progress.md` entry for Phase 1. Dependencies: P1.0–P1.8. Allowed scope: these 2 files plus the
  verification commands below (no new source). Out-of-scope drift: none. Expected artifacts: a
  documented addendum; a `progress.md` entry with every accept line's verified command and result.
  Required checks: the 5 commands below. Checkpoint type: none (AFK). Exit criteria: all 5 commands
  pass and are recorded verbatim (with actual output/exit codes) in `progress.md`.
  1. Append a new section to `docs/decisions/0001-runtime-and-reuse.md` (do not edit any existing
     section; this is additive, matching its own "living record" self-description):
     ```markdown
     ## 12. Phase 1 finding — `JsonlAuditStore.read()`'s corrupt-line-skip weakens tamper detection
     for JSON-syntax-breaking mutations

     `plan_v1.md`'s Phase 1 accept line ("any single-byte mutation of the evidence log fails
     `verify()`") does not hold universally against the already-built `JsonlAuditStore`: a
     single-byte mutation that breaks JSON syntax (e.g. corrupting the entry's opening `{`) causes
     `read()`'s `try { JSON.parse(line) } catch { ...; continue; }` block (added in Phase 0 for
     live-log-tailing resilience against a torn write) to silently skip that line. For a
     single-entry log, this makes `verifyChain()` return `{valid: true}` vacuously rather than
     `{valid: false}`. Confirmed and pinned with a dedicated test
     (`packages/core/src/verdict/verdict-log.spec.ts`, "KNOWN GAP: a structural-JSON-breaking
     single-byte mutation is skipped by read(), not flagged as invalid").

     **Decision (approved as this plan's Open Decision #1, prior to BUILD reaching this step):**
     not fixed in Phase 1 — `audit-log/jsonl-store.ts` is explicitly out of scope to modify this
     phase (Phase 1's task constraints: "Phase 1 does not touch audit-log/*.ts except to consume
     them"). Phase 1's property test is scoped to syntax-preserving single-byte mutations
     (exhaustive over that space) instead, which covers realistic tampering (changing a value's
     content) even though it does not cover syntax-destroying tampering. This narrowing was
     presented to and approved by the user/router before BUILD executed P1.6 — it was not decided
     unilaterally by this plan (see the Phase 1 plan's "Open Decisions" section).

     **Recommended follow-up (not decided here):** a future phase could change `verifyChain()` to
     track "lines read" vs. "entries successfully parsed and chain-verified" and report
     `{valid: false, brokenAt: <first unparseable line's position>}` on any discrepancy, rather
     than treating a corrupt line as if it never existed. This would preserve `read()`'s
     live-tailing tolerance (a torn write during a poll should not crash a dashboard) while closing
     the tamper-detection gap specifically inside `verifyChain()`'s stricter security contract.
     ```
  2. Run: `pnpm install && pnpm typecheck && pnpm lint && pnpm test` — Expected: all exit 0; test
     count includes all new Phase 1 spec files.
  3. Run: `pnpm audit --audit-level=high` — Expected: exit 0 (no new high/critical findings from
     adding `zod`).
  4. Run: `cat packages/core/package.json | grep zod` — Expected: `"zod": "^4.5.4"` (or the
     resolved `4.5.x` patch) present under `dependencies`.
  5. Run: `pnpm -F @orbital/core exec vitest run src/verdict` — Expected: every spec under
     `src/verdict/` passes (evidence, timeline-entry, checked, recommendation, verdict,
     verdict-log, field-coverage — 7 spec files).
  6. Record all 5 commands + their actual output/exit codes as a new, dated entry at the top of
     repo-root `progress.md` (newest entry first, per the established Phase 0 convention).
  7. Commit: `git add docs/decisions/0001-runtime-and-reuse.md progress.md && git commit -m "docs: Phase 1 exit-gate verification, ADR 0001 addendum (jsonl-store tamper-detection gap)"`

---

### Risks And Mitigations
| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| `verdict-log.ts`'s sentinel `AuditEntryInput` mapping (fixed `actor`/`tool`/`compliance_mapping`) does not match what Phase 3's real orchestrator needs, forcing a breaking change to `appendVerdict()`'s signature | 3 | 2 | 6 | `parseVerdictFromEntry()` only depends on `entry.tool === 'verdict.append'` and `entry.args.verdict` — Phase 3 can widen `appendVerdict()`'s parameters (e.g. accept an optional `actor`/`complianceMapping` override) without breaking the reader side |
| The structural-JSON-mutation tamper-detection gap (P1.6/ADR 0001 §12) is a real, if narrow, security-property weakness that this plan documents but does not fix | 2 | 4 | 8 | Pinned with an explicit, permanently-failing-if-fixed regression test so it cannot silently regress further or be forgotten; recommended follow-up recorded in ADR 0001 for a future phase to pick up deliberately |
| zod v4's API differs from the design doc's example `^3.x` guidance (e.g. `z.record()` requires two arguments in v4, not one) in ways this plan's code did not anticipate | 2 | 2 | 4 | This plan's schema code already uses the v4 two-argument `z.record(z.string(), z.unknown())` form throughout, verified against the currently-published `zod@4.5.4` API before writing any schema code |
| `exportEvidence()`'s `compliance_mapping: ['SOC 2']` tagging convention is later found to conflict with a real SOC 2 audit process that expects `compliance_mapping` to reflect actual compliance-control scoping, not a generic "this is a verdict" marker | 2 | 2 | 4 | Documented explicitly as an Inferred assumption in this plan; low switching cost (a single constant in `verdict-log.ts`) if Phase 3+ needs a different/dynamic mapping strategy |
| The exhaustive byte-mutation loop (P1.6) is slow if the fixture's serialized line is very long, risking a flaky/slow CI run | 1 | 2 | 2 | The `vrd0142Fixture` is a single verdict with 2 evidence items, 3 timeline entries, 2 checked items — its serialized line is a few KB at most; `verifyChain()` on a single-entry log is O(1) per call, so even a few hundred iterations complete in well under a second |
| Open Decision #1 (accept-line-1 narrowing) is rejected by the router/user, invalidating P1.6's and P1.9's already-drafted implementation, which assumes the Recommended Default was approved | 2 | 3 | 6 | P1.6/P1.9 are explicitly gated on this approval in the Phase Plan (see P1.6's task header and the Phase Dependency Map); if rejected, BUILD stops before P1.6 and a fresh PLAN cycle proposes an alternative (e.g. a different test-scoping strategy, or a scoped exception to modify `audit-log/jsonl-store.ts` after all) rather than the plan silently forcing its own default through |

### Summary
- Plan saved: `docs/plans/2026-09-09-plan-phase-1-verdict-model-evidence-chain-plan.md`
- Phases: 10 (P1.0–P1.9)
- Risks: 5 identified
- Open decisions: 1 (accept-line-1 narrowing — requires explicit approval before BUILD reaches
  P1.6; see Open Decisions)
- Key decisions: real `JsonlAuditStore`/`exportEvidence()` API used (not `plan_v1.md`'s informal
  names); `verdict-log.ts` bridge module maps `Verdict` into `AuditEntryInput.args.verdict` with
  sentinel metadata; `RelatedVerdictSchema` gains an optional `severity` field beyond the design
  doc's literal shape to cover `severityDot`; `RecommendationSchema` gains a required
  `reversibility` field (+ optional `reversibilityNote`) to cover `plan_v1.md`'s own third
  Recommendation component, missing from the design doc; single-byte-mutation property test's
  scoping to syntax-preserving mutations is a Recommended Default, not yet approved (structural-
  mutation exception explicitly pinned and documented regardless of the outcome); `zod@^4.5.4`
  added via `docs/decisions/0002-zod-schema-validation.md`.

### Recommended Skills for BUILD (SKILL_HINTS for Router)
- `craftflow:test-driven-development` — every file in this phase is genuinely new code requiring
  real RED→GREEN cycles (unlike most of Phase 0's file ports).
- No React/MongoDB/etc. complementary skill applies — plain TypeScript schema/library code.

### Confidence Score: 82/100
- Every actual `audit-log/*.ts` API signature was read directly from source this session (not
  assumed from `plan_v1.md`'s prose, which was found to be factually inaccurate about method
  names) (+25 for concrete, source-verified grounding).
- Every field in the screen field-inventory doc is accounted for in the schema or explicitly
  documented as derived, including the `severity`-on-`RelatedVerdictSchema` deviation with a named
  justification; separately, `plan_v1.md`'s own Recommendation field list (a higher-authority
  source than the screen doc) is now also fully covered after this revision added the previously
  missing `reversibility` field (+20).
- Test commands are specific and scoped per task, with exact expected output (+15 — reduced from
  the prior draft's +20 because a fresh review found a real gap in the original test/schema
  coverage, meaning the test specificity did not, by itself, catch a missing required field; test
  commands are now corrected but this softens confidence in first-pass completeness generally).
- Risk mitigations defined for all 5 identified risks (+20).
- File paths exact throughout (+15 baseline), minus a deduction: the structural-JSON-mutation gap
  remains a genuine, real limitation this plan surfaces and now correctly gates as an unresolved
  Open Decision rather than a silently-settled default; the exact resolved `zod` patch version
  (`4.5.x`) is left to `pnpm install`-time resolution rather than hand-pinned; and the plan's own
  internal-consistency defect (Open Decisions previously said "None" while the accept line was
  actually unmet) was only caught by an independent fresh review, not this plan's own drafting
  process (deducted 18 for these three residual/process uncertainties, all explicitly flagged
  rather than hidden).

**Key Assumptions**:
- `verdict-log.ts`'s sentinel `AuditEntryInput` mapping (`tool: 'verdict.append'`, `actor:
  'orbital-orchestrator'`, `decision: 'log'`, `compliance_mapping: ['SOC 2']`) is a reasonable
  Phase 1 default; Phase 3's real orchestrator may need a richer/dynamic mapping (inferred, not
  proven — flag in `progress.md` if Phase 3 needs to change it).
- `RecommendationSchema.reversibility`'s shape (required 3-value enum + optional free-text note) is
  a reasonable engineering call for a field `plan_v1.md` names but does not itself shape (inferred,
  not proven).
- The single-byte-mutation property test's scoping to syntax-preserving mutations is believed to be
  the correct interpretation of `plan_v1.md`'s accept line given the already-built,
  out-of-scope-to-modify `JsonlAuditStore` — this is a forced, documented narrowing, not a silent
  shortcut. **This is explicitly NOT yet an approved assumption** — it is the subject of Open
  Decision #1 and must not be treated as settled until the router/user signs off.

### Findings
- `plan_v1.md`'s Phase 1 prose names (`EvidenceLog.append()`, `exportEvidence(range)`, `.verify()`)
  do not correspond to any real exported symbol in the already-built `audit-log` module. Every
  later phase's plan should use the real names documented in this plan's Durable Decisions
  section.
- `JsonlAuditStore.read()`'s corrupt-line-skip behavior (a Phase 0 resilience feature) creates a
  real, provable gap against `plan_v1.md`'s literal "any single-byte mutation ... fails verify()"
  wording for JSON-syntax-breaking mutations specifically. This is the single most important
  finding of this plan and is pinned with a permanent regression test plus an ADR 0001 addendum
  rather than smoothed over. **A fresh review correctly caught that the original draft of this plan
  presented the recommended narrowing as already-decided ("Open Decisions: None") rather than
  surfacing it for approval per `plan_v1.md`'s own phase-stop rule — this revision fixes that
  framing without changing the underlying technical recommendation.**
- The design doc's `RelatedVerdictSchema` shape (`{id, title, orbit, issuedAt, relation}`) omits a
  representation for the screen's `severityDot` field; this plan adds an optional `severity` field
  to close that specific gap.
- The design doc's and this plan's original `RecommendationSchema` shape
  (`{action, suggestedManifests, blastRadius}`) omitted `reversibility`, a field `plan_v1.md` line
  48 names explicitly as one of Recommendation's three components. A fresh review caught this gap
  (it was not caught by the screen-field cross-check, since the field is never rendered on the
  screen artboard); this revision adds it as a required field.

### Task Status
- Follow-up tasks created: None (craftflow does not create execution tasks from a PLAN — router
  creates them from this approved plan).
- **CRITICAL:** Now execute the `TaskUpdate` tool to mark `{TASK_ID}` as completed. Do not just
  write completed.

**Note:** the Task ID supplied for this run is the literal placeholder
`n/a — task-tool fallback active (capabilities.task_tools_available=false)`, which per the Task
Completion instructions indicates task-tooling is not available in this session. No `TaskUpdate`
call is made; this is stated plainly rather than silently skipped.
