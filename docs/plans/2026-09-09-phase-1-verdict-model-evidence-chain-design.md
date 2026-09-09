# Phase 1 — Verdict model and evidence chain — Design

## Purpose

Define the `Verdict` schema and its component types (`Evidence`, `TimelineEntry`, `Checked`, `Recommendation`) as zod schemas in `packages/core`, wired through the already-extracted, hash-chained `EvidenceLog`, so that every verdict Orbital produces can be validated, appended, exported, and tamper-detected.

## Users

Downstream: the orchestrator (writes verdicts through this schema), the server/UI layer (reads verdicts back out), and an auditor exporting evidence. Directly: whoever implements Phase 2+ (orchestrator, orbits) — they need a stable, documented contract to write against.

## Success Criteria (from `plan_v1.md`, unchanged)

- Property test: any single-byte mutation of the evidence log fails `verify()`.
- A fixture verdict round-trips `schema -> log -> export -> schema`.
- The verdict-detail screen's fields are all present in the schema — checked against `docs/screens/verdict-detail-fields.md` (now extracted and saved; this was the blocking gap from the initial brainstorm pass and is resolved).

## Constraints

- zod is a new dependency this phase (explicitly deferred from Phase 0) — needs a `docs/decisions/` entry naming the rejected alternative (see Approach below).
- Schemas live in `packages/core`; they are written through the existing `EvidenceLog.append()` / `exportEvidence()` — Phase 1 does not touch `audit-log/{types,hash,jsonl-store,logger,evidence,index}.ts` except to consume them.
- No Phase 2+ work (orbits, orchestrator, server, UI) in scope.
- Sibling repos (`../ai-craft`, `../shield`, `../pulse`) remain untouched.

## Out of Scope

- Actually generating verdicts (orchestrator logic) — Phase 3.
- UI rendering of verdicts — Phase 4.
- `suggestedManifests` content/shape beyond "an attachable manifest reference" — no manifest-generation logic exists yet; the field just needs to be representable.
- The "View full trace and tool calls" and "Open raw event" UI affordances — links into other data, not verdict-schema fields.
- Relative-time rendering (e.g. "6 min ago") — a UI-layer derivation from `issuedAt`, not a schema field.

## Approach Chosen

Add `zod` (`^3.x`, latest published) as a new runtime dependency of `packages/core`. Rejected alternative: hand-rolled TypeScript type guards / `io-ts` — zod already appears as a transitive dependency of `@ai-craft/agent-llm` (via `ai`), is the de facto standard for this kind of schema+validation+parse-to-type work in the existing stack, and `plan_v1.md` names it directly as the Phase 1 tool. Record this in `docs/decisions/0002-zod-schema-validation.md`.

Define schemas as a `packages/core/src/verdict/` module: one file per type (`evidence.ts`, `timeline-entry.ts`, `checked.ts`, `recommendation.ts`, `verdict.ts`), each exporting a zod schema plus its inferred TypeScript type (`z.infer<...>`), re-exported from `packages/core/src/index.ts`. A verdict is validated with `VerdictSchema.parse(...)` before being handed to `EvidenceLog.append()`; `exportEvidence()`'s output is re-validated with the same schema on the way back out, proving the round trip.

## Architecture

```
packages/core/src/verdict/
  evidence.ts          EvidenceSchema
  timeline-entry.ts     TimelineEntrySchema (references Evidence by id)
  checked.ts            CheckedSchema
  recommendation.ts     RecommendationSchema
  verdict.ts            VerdictSchema (composes the above)
  index.ts              re-exports
```

Consumers call `VerdictSchema.parse(candidate)` to get a typed, validated `Verdict`, then `evidenceLog.append(JSON.stringify(verdict))` (or whatever the existing `EvidenceLog` append signature is — Phase 1 must read `audit-log/jsonl-store.ts`/`logger.ts` to match it exactly, not assume). Export goes through the existing `exportEvidence(range)`, and the exported entries are parsed back with `VerdictSchema` to prove the round trip.

## Components

- `EvidenceSchema` — `id`, `source`, `timestamp`, `rawFields` (a `z.record(z.string(), z.unknown())` — source-specific, deliberately not source-typed per the field-inventory note), and a raw-event reference/link field.
- `TimelineEntrySchema` — `time`, `orbit` (`z.enum(['Identity','Workloads','Network','Posture','Orchestrator'])`), `summary`, `detail`, `evidenceRef` (optional — the orchestrator's final correlating entry has none).
- `CheckedSchema` — `claim`, `reason`, `reassuring` (boolean).
- `RecommendationSchema` — `action`, `suggestedManifests` (array, shape TBD-minimal — e.g. `z.array(z.object({ name: z.string(), content: z.string() }))` as a placeholder attachable-manifest shape), `blastRadius`.
- `VerdictSchema` — composes all of the above plus the header fields: `id`, `severity` (enum), `confidence` (0–1 number), `confidenceRationale`, `status` (enum), `issuedAt` (ISO timestamp), `title`, `whatHappened`, `timeline` (array of `TimelineEntry`), `evidence` (array of `Evidence`), `checked` (array of `Checked`), `recommendation`, `affectedAsset` (key/value record per the field inventory: pod, namespace, node, image, serviceAccount, owner), `investigationTrace` (`durationSeconds`, `costEur`, `steps: {tier, actor?, description}[]`), `relatedVerdicts` (array of `{id, title, orbit, issuedAt, relation}`).

`orbitsInvolved` is derived (distinct orbits in `timeline`), not stored, per the field-inventory doc — planner should confirm this is acceptable or add it as a stored convenience field.

## Data Flow

Orchestrator (future, Phase 3) builds a candidate verdict object → `VerdictSchema.parse()` → on success, `EvidenceLog.append()` writes it as a hash-chained entry → delivery (Slack/webhook, Phase 3/4) reads the same validated object. Audit path: `exportEvidence(range)` → each exported entry parsed again with `VerdictSchema` → any tampering in the log (single-byte mutation) must already have failed `EvidenceLog`'s own `verify()` before export is even attempted — the schema round-trip test proves the *shape* survives the log, the log's own hash chain proves *integrity*.

## Error Handling

- `VerdictSchema.parse()` throws a `ZodError` on malformed input — this is a caller bug (orchestrator produced a bad object), not a runtime condition to swallow; let it throw.
- Log tamper detection is entirely `EvidenceLog`'s existing responsibility (already built and tested in Phase 0) — Phase 1 does not reimplement hash verification, it writes a property test that proves the schema-shaped fixture still trips it.

## Testing Strategy

- Unit specs per schema file (valid fixture parses; a handful of invalid-shape fixtures rejected with the expected zod issue).
- Property test (`fast-check` or manual byte-flip loop — planner to choose, no new dependency beyond what's already available unless justified) over the append→verify path: take a valid fixture verdict, append it, then mutate any single byte in the resulting log line, and assert `verify()` fails for every mutation position tried (or a representative sample if exhaustive is too slow).
- Fixture round-trip test: one hand-written `Verdict` fixture matching every field in `docs/screens/verdict-detail-fields.md` (derived directly from the `VRD-0142` example on the screen) → `parse` → `append` → `exportEvidence` → `parse` again → deep-equal to the original.
- Field-coverage check: a test (or a documented manual cross-check in the plan) that walks `docs/screens/verdict-detail-fields.md` and confirms every listed field has a corresponding schema field — satisfies the third accept criterion directly.

## Questions Resolved

- Q: The verdict-detail screen artifact referenced by Phase 1's accept criteria didn't exist in the repo — how to proceed?
  A: User provided the Claude Design canvas artifact (`cf4b6c39-f781-4b3e-a070-001124199d25`). Extracted its `Verdict.dc.html` artboard directly and wrote the field inventory to `docs/screens/verdict-detail-fields.md`. No further ambiguity — the schema shape above is derived from that extraction.
- Q: Is there a foundation-v0.1.md?
  A: Yes, user supplied it; saved to `docs/foundation-v0.1.md`. Confirms the verdict field list and product framing used above; no contradictions with `plan_v1.md`.
