# 0006 — Signed evidence export: deferred to a future phase

Status: accepted, 2026-09-10.

## Context

`plan_v1.md`'s Phase 5 line names "Signed evidence export (borrow `shield/policy-signing` shape
only if a buyer asks)" as conditional, and the phase's own accept line ("a fresh machine goes
from clone to a live UI with three verdicts in under ten minutes") does not exercise signed
export at all. `packages/core/src/audit-log/evidence.ts`'s `exportEvidence()` already produces
an `EvidenceBundle` (control, generatedAt, entries, summary) — the input a future signing layer
would sign — but nothing in this repo signs or verifies that bundle today.

## Decision

Defer building signed evidence export. Record here, now, the intended future shape so the
decision and its rationale survive even though no code is written this phase:

- **Shape borrowed for reference only** (never imported, never copied — `orbital/CLAUDE.md`'s
  hard rule: code extracted from `shield` lives in `packages/core` with a real file-header
  citation, never a live import) from `../shield/packages/policy-signing`: a
  sign-artifact/verify-artifact/file-signer/file-verifier/keygen/attest-tool-manifest pattern —
  i.e. a detached signature over the canonicalized `EvidenceBundle` JSON (the same
  `json-canonicalize` dependency `packages/core` already uses for `computeEntryHash()`,
  `packages/core/src/audit-log/hash.ts`), verifiable independently of the evidence log itself.
- **Trigger condition to build it for real:** a design partner or buyer explicitly asks for
  non-repudiation / third-party-verifiable evidence export (the plan's own conditional framing).
  Until then, `exportEvidence()`'s existing, unsigned `EvidenceBundle` output is the full v1
  capability.
- **Where it would live:** `packages/core/src/audit-log/signing.ts` (new file), re-using the
  existing `hmacKey`-style secret-handling convention already established for
  `JsonlAuditStore`'s own tamper-detection HMAC option (`jsonl-store.ts`'s
  `JsonlAuditStoreOptions.hmacKey`) rather than inventing a second secret-management pattern.

## Rejected alternatives

- **Build a minimal signing layer now, ungated:** rejected — the accept line does not test it,
  and building unused cryptographic-signing code without a real consumer risks an unreviewed,
  unverified implementation sitting dormant (a real security liability for signing code
  specifically) until a buyer actually needs it.
- **Copy `shield/policy-signing`'s code directly into `packages/core`:** rejected outright by
  `orbital/CLAUDE.md`'s hard rule — code extracted from `shield` must be ported with a real
  file-header citation (repo/path/commit), never live-imported; deferring the whole feature
  avoids doing either half-way.

## Consequences

- **Positive:** zero new dependency, zero new attack surface, zero unreviewed cryptographic code
  shipped in v1.
- **Negative:** a design partner asking for signed export today gets "not yet, here's the
  documented shape" rather than a working feature — acceptable per the plan's own conditional
  framing ("only if a buyer asks").
- **Follow-up:** if/when triggered, the future implementer should re-read this ADR plus
  `../shield/packages/policy-signing`'s current source before designing `signing.ts`, and add a
  fresh dependency ADR for whatever signing library is chosen (e.g. Node's built-in `crypto`
  `sign`/`verify` if sufficient, avoiding a new dependency entirely).
