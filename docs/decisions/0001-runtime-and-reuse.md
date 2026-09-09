# 0001 — Runtime dependency workarounds and reuse decisions

Status: living record, updated as Phase 0 build work hits reuse/runtime gaps documented in
`docs/plans/2026-09-08-plan-phase-0-scaffold-extraction-plan.md`.

## 1. Fixed v1 decisions carried into Phase 0

These were fixed at planning time (`plan_v1.md`) and re-verified against the actual state of
`../ai-craft` and `../shield` during this BUILD session, not re-litigated:

- **Stack:** TypeScript, Node 22, pnpm workspaces, vitest, tsup. No Nx in v1.
- **Runtime dependency list, exact:** `packages/core`'s `dependencies` are exactly
  `@ai-craft/agent-llm` and `@ai-craft/agent-observer` (plus `json-canonicalize`, see decision 3
  below, as an internal implementation detail of the audit-log hash chain — not one of the two
  named `@ai-craft/*` packages but still a real runtime dependency). Dev-only:
  `@ai-craft/evals` (omitted this phase, decision 7) and `@ai-craft/agent-probe`. Verified via
  `cat packages/core/package.json` — no `zod`, no `tokentracker`, no `tslib` present.
- **Extraction-with-provenance rule:** code ported from `ai-craft`/`shield` lives in
  `packages/core` with the source repo, path, and commit recorded in the file's header comment.
  Orbital owns the ported copy; it does not import the source packages for that code.
- **Never modify sibling repos:** `../ai-craft`, `../shield`, `../pulse` were not written to from
  this repo at any point in Phase 0. Verified at the P0.8 exit gate via `git status --porcelain` in
  each: `../ai-craft`'s dirty files are `docs/craftflow.md`, `tools/craftflow-plugin/*`,
  `next_steps.md`, `packages/brain/plan_portal.md`, `packages/tokentracker/plan_portal.md`,
  `plan_portal.md`, `tools/craftflow-plugin/AGENT_CRITICAL_GUARDRAILS.md`,
  `tools/craftflow-plugin/plugins/craftflow/.craftflow/` — none touch `packages/agent-loop` or
  `packages/agent-observer`, the two Orbital extraction sources; `../shield`'s dirty files are
  `docs/plans/2026-08-23-shield-landing-docs-reference-{design,plan}.md` — none touch
  `packages/{audit-log,evaluator,decision-block,policy-schema}`, the four Orbital extraction
  sources; `../pulse` is fully clean.
- **Read-only agents:** every tool goes through `TrustedToolRegistry`; RBAC is `get`/`list`/`watch`
  only; a test (`registry-denylist.spec.ts`) enumerates the registry against a write-verb
  denylist (see decisions 9–10 for that denylist's own remediation history).
- **In-process tools, not MCP:** tool calls are direct in-process function calls.

## 2. `@ai-craft/agent-llm@0.1.1` and `@ai-craft/agent-observer@0.1.0` ship broken npm packages (P0.1)

Both published packages' `index.js` re-exports a compiled `./src/index.js` that was never
published — only `.ts` sources ship. Confirmed independently via `npm pack` for both. Neither
package has any other published version.

**Decision:** `pnpm patch` both packages locally (compile their own source with their own
tsconfig, point the shim at the real compiled output). See `patches/@ai-craft__agent-llm@0.1.1.patch`
and `patches/@ai-craft__agent-observer@0.1.0.patch`, applied via commit `c1c7b79`. Temporary
workaround — remove once `ai-craft` publishes a real build.

## 3. `json-canonicalize` version bump `^2.0.0` -> `^3.0.0` (P0.3)

The plan pinned `json-canonicalize@^2.0.0` for the audit-log hash chain
(`import { canonicalize } from 'json-canonicalize'`). The pinned `2.0.1` npm publish is broken:
its `package.json` `main` field points to `./bundles/index.umd.js`, which the published tarball
never actually ships (confirmed via `npm pack`).

**Decision:** bump to `^3.0.0` in `packages/core/package.json` (commit `f055a39`), whose published
build is intact. `json-canonicalize` is an internal implementation detail of the audit-log's hash
chain, not imported anywhere else in this codebase (`grep -rn json-canonicalize packages/core/src`
shows only `audit-log/`'s own files), so the bump has a single call site and no cross-package
break. Also enabled `globals: true` in `packages/core/vitest.config.ts` in the same commit,
matching shield's own `audit-log` vitest config, so the ported spec's `beforeEach`/`test`/
`expect`/`vi` globals resolve without adding explicit vitest imports.

## 4. Published `@ai-craft/agent-observer@0.1.0` has no `PrometheusExporter` export (P0.4)

Reconfirmed at BUILD time (Task P0.4, step 0) via `npm view @ai-craft/agent-observer@0.1.0
dist.tarball`, downloading that exact tarball, and running `grep -rin "prometheus"` across the
full extracted package — zero matches. `package/src/index.ts`'s export list contains no
`Prometheus*` export. Matches both independent planning-time checks.

**Decision (unchanged from planning):** extract `prometheus.ts`/`prometheus.spec.ts` from
`../ai-craft` into `packages/core/src/prometheus-sink.ts`/`prometheus-sink.spec.ts`, rewritten to
import `Sink`/`AgentRunEvent` from the published `@ai-craft/agent-observer` public API. This
extraction is explicitly temporary — delete it in Phase 1 once `ai-craft` publishes
`agent-observer@0.2.0` and Orbital re-pins.

## 5. BLOCKING — `AgentRunEvent`/`Sink` type-shape mismatch between published `0.1.0` and local `../ai-craft` tree (P0.4, step 0 amendment)

**Extraction ABORTED.** Task P0.4's BUILD-time gate (step 0 amendment, approved at BUILD
sign-off) requires diffing the `AgentRunEvent`/`Sink` type shapes between the published `0.1.0`
tarball and `../ai-craft`'s local tree at the same commit, aborting the extraction if they differ
in any way. They differ. Steps 1–9 of P0.4 (prometheus-sink extraction and the run-observer that
depends on it) did not proceed. Task P0.4's model-router work (steps 10–14, independent of this
extraction) proceeded; the full barrel export (step 15) exports only what exists.

### Verification performed

- `npm view @ai-craft/agent-observer@0.1.0 dist.tarball` →
  `https://registry.npmjs.org/@ai-craft/agent-observer/-/agent-observer-0.1.0.tgz`
- Downloaded and extracted that exact tarball to a scratch directory.
- `cd ../ai-craft && git rev-parse HEAD` → `991d840ae5fc06bd9ab7295e74169176751d1713` (matches the
  commit named in the plan header — the local working tree is genuinely at that commit, not a
  later one).
- Read `package/src/core/types.ts` and `package/src/core/event-bus.ts` from the extracted tarball,
  and `../ai-craft/packages/agent-observer/src/core/{types,event-bus}.ts` from the local tree, and
  compared field-by-field.

### Exact diff

**`Sink` interface: identical.** Both tarball and local tree define:
```ts
export interface Sink {
  onEvent(event: AgentRunEvent): void | Promise<void>;
}
```
Same single method, same signature (aside from a doc comment added locally). No field
difference on `Sink` itself.

**`AgentRunEvent` interface: differs.** The local tree has strictly more fields/union members
than the published `0.1.0` tarball:

| Field / member | Published `0.1.0` tarball | Local `../ai-craft` tree (commit `991d840a`) |
|---|---|---|
| `AgentEventType` union | 12 members, no `'insight'` | 13 members, includes `'insight'` |
| `parent_run_id?: string` | absent | present |
| `tool_result_content?: unknown` | absent | present |
| `retry_count?: number` | absent | present |
| `insight?: { kind, run_id, session_id?, detail }` | absent | present |
| `AgentUsage.cache_write_tokens?: number \| null` | absent | present |
| `AgentUsage.cache_read_tokens?: number \| null` | absent | present |

`EventBus`/`EventBusOptions` (not in the gate's required-compare scope, but observed while
reading the same files) also diverge substantially — the local tree adds `Analyzer` support,
`maxDrainQueueSize`, and a re-entrant drain queue; the published tarball's `EventBus` is the
simple synchronous-dispatch version with only `sampleRate`.

**Root cause (not required by the gate, noted for the next decision):** the local `../ai-craft`
working tree's git HEAD hash matches the commit recorded in this Orbital plan
(`991d840ae5fc06bd9ab7295e74169176751d1713`), yet its `agent-observer` source is materially ahead
of what npm has published under version `0.1.0`. This means `agent-observer@0.1.0`'s published
source and the commit hash the Orbital plan pinned do not actually correspond to the same
tree state for this package — `ai-craft`'s publish process and its git history are out of sync
for this package/version. This is an `ai-craft`-side inconsistency, not an Orbital bug; per the
hard rule, `../ai-craft` is never modified from this repo.

**Consequence per the gate's own reasoning:** `prometheus-sink.ts`'s rewritten import
(`import type { AgentRunEvent, Sink } from '@ai-craft/agent-observer';`) would bind
`PrometheusExporter`'s logic — written and tested against the local tree's richer shape — to the
published package's narrower shape. `PrometheusExporter.onEvent` itself only reads
`event.event_type`, `event.provider`, `event.model`, `event.latency_ms`, `event.cost_usd`,
`event.usage.input_tokens`/`output_tokens` — none of the newly-diverged fields — so this specific
extraction is very likely incidentally safe at the field level actually read. The gate's
instruction is unconditional ("if they differ in ANY way, abort"), independent of whether this
particular consumer happens to read only the unchanged fields, because the risk it guards against
is structural drift compiling silently and behaving wrong at runtime for ANY future consumer of
these published types — not just this one. Followed as written.

### Required follow-up (not resolved by this BUILD session)

A fresh decision is needed before extracting `prometheus-sink.ts`/`run-observer.ts` and before
resuming/reopening the Prometheus `/metrics` deliverable in Phase 0. Options for that follow-up
decision (not decided here):
- Re-pin the `../ai-craft` commit reference in this plan to whatever commit npm's `0.1.0`
  actually published from (requires `ai-craft`-side history/tag investigation, out of scope for
  this repo).
- Accept the risk explicitly (documented, scoped to the fields `PrometheusExporter` actually
  reads) and proceed with the extraction anyway — requires an explicit user/router decision, not
  a builder-agent improvisation.
- Wait for `agent-observer@0.2.0` (which is expected to ship `PrometheusExporter` natively per
  the original fit-audit) and skip the temporary extraction entirely.

### Resolution — user approved scoped risk acceptance

The user was consulted with the exact diff above and responded: **"Accept scoped risk,
proceed."** This selects the second follow-up option: proceed with the `prometheus-sink.ts`/
`run-observer.ts` extraction against the published `@ai-craft/agent-observer@0.1.0` types,
accepting the documented type-shape divergence (`parent_run_id`, `tool_result_content`,
`retry_count`, `insight` — all absent from the published `AgentRunEvent`, present locally),
scoped specifically to the fact that `PrometheusExporter.onEvent` only reads `event.event_type`,
`event.provider`, `event.model`, `event.latency_ms`, `event.cost_usd`, and
`event.usage.input_tokens`/`output_tokens` — none of which are among the 4 diverged fields.
This is an explicit user decision, not a builder-agent improvisation. Steps 1–9 of Task P0.4
(prometheus-sink and run-observer extraction) proceed on this basis; the accepted structural-drift
risk for any *future* consumer of these published types (not just `PrometheusExporter`) remains
open and is not resolved by this decision — a future consumer that reads any of the 4 diverged
fields would need its own risk review before depending on `@ai-craft/agent-observer@0.1.0`'s
published `AgentRunEvent` type.

## 6. `createModelRouter` fallback amendment — explicit `fallback: 'byo' | 'fail'` option (P0.4)

`plan_v1.md`'s "Decisions fixed for v1" model-routing line was updated (before this BUILD session)
to require `createModelRouter` to take an explicit `fallback: 'byo' | 'fail'` option, defaulting
to `'fail'`: if the local SLM endpoint is down and `fallback: 'fail'` (the default), the call
rejects with a typed `LocalModelUnavailableError` naming the local endpoint, rather than silently
routing cluster data to the BYO frontier model. Only `fallback: 'byo'` falls back, and the verdict
is expected to say so when it does. This exists so cluster data never leaves the local model
without an explicit operator opt-in.

**Implementation (P0.4, commit `cb26854`):** `packages/core/src/model-router.ts`'s
`createModelRouter()` implements exactly this contract. Its `stream()` method was later found
(P0.4 review, 5th REM-FIX cycle, decision 8 below) to fully buffer the local response before
yielding, which defeated streaming semantics without breaking the fallback contract; that was
fixed separately and is documented in decision 8.

## 7. `@ai-craft/evals` omitted from Phase 0

404 on npm; no user response within timeout, recommended default applied — revisit before
Phase 2.

## 8. P0.4 review findings fixed (REM-FIX, 5th cycle)

User approved fixing all 3 confirmed findings from the P0.4 review pass:

- **`PrometheusExporter` unguarded promise rejection (CRITICAL, process-crash risk):**
  `PrometheusExporter`'s constructor now attaches an internal `.catch()` handler to `this.ready`
  itself (not a separate derived promise), setting a new `degraded` getter and logging via
  `console.error`. This prevents Node 22 from treating `.ready` as an unhandled rejection when a
  caller (e.g. `createRunObserver()`) never awaits or catches it, while callers that do
  `await`/`.catch()` `this.ready` still observe the original rejection normally — multiple
  handlers on the same promise all run independently. `createRunObserver()`'s signature is
  unchanged (still synchronous) to avoid a breaking API change; the fix is fully contained in
  `PrometheusExporter`. Covered by `prometheus-sink.spec.ts` PROM-P5-1212/1213, the latter
  reproducing the exact crash shape (two exporters on the same explicit port, second constructed
  without ever touching `.ready`) with a `process.on('unhandledRejection', ...)` listener
  asserting zero unhandled rejections.
- **`model-router.ts` `stream()` fully buffered before yielding (HIGH):** rewritten to `yield`
  each event from `local.stream()` incrementally inside the `for await` loop instead of
  collecting into an array first. Fallback-safety preserved: if `local.stream()` throws before
  any event was yielded, behavior is unchanged (fallback to `byo.stream()` when
  `fallback: 'byo'`, otherwise `LocalModelUnavailableError`). If `local.stream()` throws *after*
  at least one event was already yielded to the caller, the generator now rethrows the raw local
  error as a terminal failure for that call — it no longer silently falls back to `byo` mid-stream
  (which would previously interleave a byo event into what the caller believed was the local
  stream). Covered by 4 new specs in `model-router.spec.ts` under `describe('createModelRouter
  stream()')`.
- **ADR field-list inaccuracy (HIGH, doc-only):** corrected above — `PrometheusExporter.onEvent`
  reads `event.event_type`, `event.provider`, `event.model`, `event.latency_ms`, `event.cost_usd`,
  `event.usage.input_tokens`/`output_tokens`; it never reads `event.run_id` or `event.ttft_ms`.

## 9. Denylist matcher round 1 (6th REM-FIX cycle) — moved to production code, word-boundary matching, K8s verbs added

User approved fixing P0.5's denylist design gaps (commit `b7881be`):

- **Unreachable from `dist/` (fixed):** `WRITE_VERB_DENYLIST` and its matching predicate
  previously lived inline in `packages/core/src/tools/registry-denylist.spec.ts` — a `.spec.ts`
  file `tsup` never builds into `dist/`. This contradicted the plan's "exported for Phase 2 reuse"
  exit criterion: nothing importing `@orbital/core` could actually reach the denylist. Confirmed
  unreachable via `pnpm -F @orbital/core build && grep -rn DENYLIST packages/core/dist` finding
  nothing before this fix. Moved to production code at `packages/core/src/tools/denylist.ts`
  (exporting `WRITE_VERB_DENYLIST` and `containsWriteVerb()`) and re-exported from
  `packages/core/src/index.ts`, so Phase 2 can `import { WRITE_VERB_DENYLIST, containsWriteVerb }
  from '@orbital/core'`.
- **Substring false positive (fixed):** matching switched from raw case-insensitive substring
  matching (`name.includes(verb)`) to word-boundary/segment matching. Under substring matching,
  `'bind'` matched inside the legitimate domain noun `'bindings'` — `list_rbac_bindings`, a real
  Phase 2 read-tool name per `plan_v1.md`, would have been wrongly flagged as a write tool. The new
  `toWordSegments()` splits a tool name on `_`, `-`, and camelCase boundaries and
  `containsWriteVerb()` requires a whole-segment match, so `list_rbac_bindings` / `get_role_bindings`
  are correctly not flagged while `bind_role_to_subject` still is.
- **Denylist expanded (K8s-specific mutating verbs):** the original 10 generic verbs (`create`,
  `update`, `patch`, `delete`, `exec`, `attach`, `portforward`, `escalate`, `bind`, `impersonate`)
  were joined by 11 K8s-specific mutating verbs Phase 2's read-only tools must never trip: `apply`,
  `scale`, `cordon`, `drain`, `evict`, `expose`, `replace`, `rollout`, `taint`, `label`, `annotate`.
- **Cross-package reachability proven:** `pnpm -F @orbital/core build && grep -rn
  "WRITE_VERB_DENYLIST" packages/core/dist` returns a match post-fix, confirming the symbol is now
  actually reachable from `dist/` and satisfies the "exported for Phase 2 reuse" exit criterion.

**Correction to this record:** the leftover scratch file
`packages/core/src/__scratch_close_before_ready.spec.ts` (untracked, not shipped in any commit,
self-documented in its own header as safe to delete) was previously claimed to have been noted in
this ADR; it was not actually mentioned here before this correction.

## 10. Denylist matcher round 2 (7th, final, REM-FIX cycle) — 2 fixes applied, then stopped by explicit user decision

User approved fixing exactly these 2 confirmed bugs in `packages/core/src/tools/denylist.ts`,
then explicitly stopping further matcher-hardening. Both fixes are covered by new regression
tests added first (RED, confirmed failing against the pre-fix code) in
`registry-denylist.spec.ts`, then made to pass (GREEN) by the production changes below.

- **Acronym-boundary false negative (fixed):** `toWordSegments()`'s camelCase splitter only
  inserted a boundary on lower->upper transitions, so an all-caps acronym run fused with the
  capitalized word after it (`auditCRDPatch` -> single segment `crdpatch`, matching nothing).
  Fixed by adding an acronym->word boundary rule
  (`.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')`) BEFORE the existing lower->upper rule. Verified
  `auditCRDPatch` / `syncRBACBind` / `watchPVCEvict` now all return `true` from
  `containsWriteVerb`, while previously-passing cases (`list_rbac_bindings` -> false,
  `getRoleBindings` -> false, `bindRole` -> true, and critically `listCRDBindings` -> false,
  since `Bindings` there is a plural noun, not the verb `bind`) all still hold.
- **`portforward` multi-word gap (fixed):** the denylist stored `'portforward'` as one fused
  token, but `toWordSegments()` splits multi-word tool names on separators/camelCase, so
  `port_forward_pod` / `portForwardPod` / `port-forward-pod` split into `['port', 'forward', ...]`
  and neither segment alone matched. Checked for a legitimate K8s read-only tool name that would
  contain `forward` as its own segment (e.g. a network-policy/route inspector) and found none in
  this project's target domain; added `'forward'` to `WRITE_VERB_DENYLIST` alongside the existing
  `'portforward'` entry (kept for a hypothetical fused single-token name). Verified
  `port_forward_pod` / `portForwardPod` / `port-forward-pod` now all return `true`.
- Added general camelCase regression coverage (`bindRoleToSubject`, `scaleDeployment`,
  `getPodLogs`) since the prior 6 REM-FIX cycles left `toWordSegments()`'s camelCase-support
  docstring claim untested by any actual camelCase case.

**Explicitly deferred to Phase 2 (not fixed in this cycle, per user's hard scope boundary):**

- Compound-verb tokenization gaps (e.g. `autoscale`, `rescale` — a verb fused with a prefix that
  is itself meaningful, as opposed to an acronym).
- All-caps-fused tool names (e.g. `DELETEPOD` with no lowercase anywhere to anchor a boundary
  rule against).
- The empty-registry test structural limitation: `registry-denylist.spec.ts`'s first `describe`
  block (`'ToolRegistry write-verb denylist contract'`) constructs `new ToolRegistry([])` — an
  empty registry can never fail this assertion, since there are no tool names to check. This test
  is permanently vacuous until Phase 2 registers real tool handlers. Phase 2 must rewrite that
  block to construct `new ToolRegistry([...realHandlers])` once real read-only K8s tool handlers
  exist, so the contract is actually exercised against real tool names rather than an empty list.

## 11. `pnpm.overrides` pin for `jsondiffpatch` and `esbuild` (Phase 0 exit-gate remediation, `pnpm audit`)

`pnpm audit --audit-level=high` failed Phase 0's exit gate: 5 vulnerabilities (3 low, 1 moderate,
1 high). Root cause: `jsondiffpatch@0.6.0`, pulled in transitively via
`packages/core > @ai-craft/agent-llm > ai > jsondiffpatch`, was vulnerable to prototype pollution
(`GHSA-j4fx-xxwh-2485`, high, `<0.7.6`) and, on the same resolved version, to an `HtmlFormatter`
XSS issue (`GHSA-33vc-wfww-vjfv`, moderate, `<0.7.2`). Both advisories share the same single fix
version: `jsondiffpatch@0.7.6` is npm's latest published release.

**Decision:** add a root `pnpm.overrides` entry pinning `jsondiffpatch` to `>=0.7.6` across the
whole workspace dependency tree:

```json
"pnpm": {
  "overrides": {
    "jsondiffpatch": ">=0.7.6",
    "esbuild": ">=0.28.1"
  }
}
```

**Verification performed:**
- `pnpm install` re-resolved `jsondiffpatch` from `0.6.0` to `0.7.6` everywhere it appears
  (`pnpm why jsondiffpatch -r` shows only the `0.7.6` resolution under
  `@ai-craft/agent-llm > ai > jsondiffpatch`).
- `grep -rn jsondiffpatch packages/core/src` returns no matches — Orbital's own code never imports
  `jsondiffpatch` directly; it is an internal implementation detail of `ai@4.3.19`'s diffing/patch
  utilities, so the version bump has no call-site to break in this repo.
- `pnpm audit --audit-level=high` → exit 0, 2 vulnerabilities remain (both low; see below). Both
  the high and moderate findings are gone.
- `CI=true pnpm -F @orbital/core exec vitest run` → 122/122 tests pass across 14 files (unchanged
  from before the override).
- `pnpm typecheck` and `pnpm lint` → both exit 0, no new errors.

**Second override (`esbuild >=0.28.1`), fixed as a cheap bonus:** `pnpm audit`'s remaining findings
included a low-severity esbuild dev-server arbitrary-file-read issue on Windows
(`GHSA-g7r4-m6w7-qqqr`, `<0.28.1`, via `. > tsup > esbuild`, dev-only). Confirmed both direct
consumers already declare peer ranges that accept the patched line before applying the override —
`tsup@8.5.1` requires `esbuild: ^0.27.0` (published range only, no upper pin beyond the minor) and
`vite@8.2.2` requires `esbuild: ^0.27.0 || ^0.28.0` — so `0.28.2` (npm's latest) satisfies both
without a peer conflict. Verified post-install: `esbuild --version` reports `0.28.2` and the
platform binary (`@esbuild/darwin-arm64@0.28.2`) resolved and runs correctly despite pnpm's
"ignored build scripts" warning (esbuild ships prebuilt per-platform binaries as optional
dependencies; no postinstall compile step was actually required). `tsup`/`vitest`/`vite` all still
build and test green after the bump.

**Left unfixed — real compatibility risk, not a cheap override:**
- **`ai` (low, `GHSA-rwvc-j5jr-mgvh`, `<5.0.52`):** currently resolves to `4.3.19`. The patched
  range (`>=5.0.52`) is a major version bump. `@ai-craft/agent-llm@0.1.1`'s own `package.json`
  declares `"ai": "^4.3.0"` as a direct dependency — forcing `ai@5.x` via an override would violate
  agent-llm's own declared contract and cross a major version boundary with known breaking API
  changes between the `ai` SDK's v4 and v5 generations (message/tool-call shape changes). Not
  applied.
- **`@ai-sdk/provider-utils` (low, `GHSA-866g-f22w-33x8`, `<3.0.28`):** currently resolves to
  `2.2.8` via `@ai-craft/agent-llm > @ai-sdk/azure@^1.3.0 > @ai-sdk/provider-utils`. The patched
  range (`>=3.0.28`) is likewise a major bump, and belongs to the same `@ai-sdk` v3/`ai` v5
  generation as the finding above — `@ai-sdk/azure@1.x` is built against the v2-generation
  `provider-utils`, so forcing `3.x` risks the same cross-generation incompatibility. Not applied.

Both remaining findings are low severity, dev-facing only in the `ai`/`provider-utils` case is a
file-upload-whitelist bypass and a resource-consumption issue respectively (not exploitable via
Orbital's own read-only agent tool paths), and require re-pinning `@ai-craft/agent-llm` itself to a
future release built against `ai@5.x`/`@ai-sdk/azure@2.x` — tracked as a Phase 2+ follow-up
alongside the other `@ai-craft/agent-llm` version-currency items in this ADR, not fixed here.

**Result:** `pnpm audit --audit-level=high` exit 0 — Phase 0's exit gate is satisfied. Plain
`pnpm audit` (no threshold) still reports 2 low findings, documented above as accepted/deferred.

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

**Addendum (remediation pass, same phase):** the property test's mutation-position generator
originally only enumerated bytes inside JSON string values, leaving digit characters of
unquoted numeric literals (`confidence`, `investigationTrace.durationSeconds`,
`investigationTrace.costEur`, `evidence[].rawFields.dstPort`) untested — a real gap between the
test's claimed "every syntax-preserving single-byte mutation" scope and its actual coverage.
Extended and verified empirically (`verdict-log.spec.ts`'s
`numericLiteralDigitIndices()`/`partitionNumericLiteralIndices()`): mutating a digit in a
numeric literal's fractional part, or the sole digit of a single-digit integer part, IS
syntax-preserving and IS correctly caught by `verifyChain()` (`{valid: false}`) — confirmed by
a passing test, not just inferred from `hash.ts` hashing the parsed object. Mutating the
*leading* digit of a *multi-digit* integer part (e.g. the `4` in `durationSeconds: 41` or
`rawFields.dstPort: 443`) turns it into an invalid leading-zero JSON token (`"01"`, `"043"`) —
this is the SAME already-documented JSON-syntax-breaking-mutation gap above, triggered a
different way, not a new category of gap. Pinned by a second dedicated test ("KNOWN GAP: a
structural-JSON-breaking single-byte mutation of a numeric literal (leading-zero) is also
skipped by `read()`, not flagged as invalid"). No new, previously-uncaught tamper-detection gap
was found.

## 13. Phase 2 — closing the empty-registry test gap (§10 location correction)

§10 above states "Phase 2 must rewrite that block to construct `new ToolRegistry(
[...realHandlers])`" inside `packages/core/src/tools/registry-denylist.spec.ts` itself. That
literal instruction is architecturally impossible: `packages/core` must never depend on
`packages/orbit-workloads` (fixed upstream/downstream direction — core has no knowledge of,
and must not import, any package built on top of it).

**Correction:** the real, populated-registry closing test is added instead at
`packages/orbit-workloads/src/tools/registry-denylist.spec.ts`, which imports
`ToolRegistry`/`containsWriteVerb` from `@orbital/core` (the intended, correct direction) and
constructs a `ToolRegistry` from all 6 real Phase 2 read-only tool handlers
(`list_pods`, `list_deployments`, `list_events`, `read_pod_logs`, `list_role_bindings`,
`list_cluster_role_bindings`), asserting zero write-verb violations. `packages/core`'s own
empty-registry test is left exactly as it was — it still correctly proves the denylist
matcher logic in isolation; it was never wrong, only insufficient on its own, which the new
orbit-workloads test now completes.

## 14. Phase 2 — `evals/src/scorer.ts` as a temporary `@ai-craft/evals` stand-in

`@ai-craft/evals` is still 404 on npm (re-verified this session, unchanged since §7). Per the
approved design doc's Feasibility Decision #1, `evals/src/scorer.ts` is a small, owned
recall-scoring harness (`scoreVerdict`/`computeRecall`) comparing produced verdicts against
`evals/src/fixtures/*` — the same temporary-extraction pattern as §4's `prometheus-sink.ts`.
Swap for the real package once `ai-craft` publishes it; no other Phase 2 code depends on this
module's internals beyond the `IncidentFixture`/`ScoredIncident` shapes.

## 15. Phase 2 — `@ai-craft/agent-probe@1.0.0` ships broken (same defect class as §2), plus a
    second, independent broken-workspace-dependency defect

Found while building P2.14's `agent-probe-conversational.spec.ts` (dev-only dependency,
pre-approved, no ADR needed for the dependency itself — this section documents the packaging
fix, not a new dependency decision).

**Defect 1 (same class as §2):** `@ai-craft/agent-probe@1.0.0`'s published `package.json`
declares `main`/`types`/`exports` pointing at `./index.js`/`./index.d.ts`, but the published
tarball ships no compiled output and no root-level shim at all — only raw `./src/*.ts` source.
Confirmed via a real `import('@ai-craft/agent-probe')` attempt from `evals/`, which failed with
`ERR_MODULE_NOT_FOUND` before this fix. Unlike §2's packages, this package also ships a
`.gitignore` (`index.js` / `index.d.ts` / `index.d.ts.map`, unscoped — matching at any depth)
that silently excludes not just a root shim but every nested compiled barrel file
(`dist/adapters/index.js`, `dist/runner/index.js`, `dist/strategies/index.js`) from pnpm's
patch-diff computation, which is a `.gitignore`-respecting diff; a first patch attempt that
added only a root `index.js`/`index.d.ts` shim silently produced a patch missing those three
nested barrels too, breaking `dist/index.js`'s own re-exports at runtime — caught before commit
by running a real `import()` against the patched package rather than trusting a green `tsc
--noEmit` alone (typecheck also does not catch a missing runtime file if `moduleResolution`
does not fail on it, so this was a "verify by actually importing it, not just by typechecking
it" case).

**Decision:** `pnpm patch @ai-craft/agent-probe@1.0.0` — the same remediation as §2: compile
`src/**/*.ts` locally with a standalone tsconfig equivalent to the package's own
`tsconfig.lib.json` (`module: NodeNext`, `moduleResolution: nodenext`, `declaration: true`),
delete the package's own `.gitignore` (so pnpm's patch-diff actually captures every compiled
`index.js`/`index.d.ts`, nested or not), and add root-level `index.js`/`index.d.ts` shims
re-exporting `./dist/index.js`. See `patches/@ai-craft__agent-probe@1.0.0.patch`.

**Defect 2 (independent — not present in §2's two packages):**
`@ai-craft/agent-probe@1.0.0`'s published `dependencies` field declares
`"@ai-craft/agent-llm": "workspace:*"` and `"@ai-craft/agent-observer": "workspace:*"` verbatim
— the `workspace:*` protocol was never rewritten to a real semver range at publish time (a
separate, independent packaging bug from Defect 1, since it breaks pnpm's *resolution* step,
before any patch can even apply). `pnpm install` fails immediately with
`ERR_PNPM_WORKSPACE_PKG_NOT_FOUND` otherwise, since this workspace has no local packages named
`@ai-craft/agent-llm`/`@ai-craft/agent-observer` (they are ordinary registry dependencies of
`packages/core`, not workspace siblings). **Decision:** two `pnpm.overrides` entries in root
`package.json` (`"@ai-craft/agent-probe>@ai-craft/agent-llm": "0.1.1"`,
`"@ai-craft/agent-probe>@ai-craft/agent-observer": "0.1.0"`), pinning the dependency-scoped
version to the same real, already-patched versions `packages/core` already depends on directly.
An in-patch `package.json` edit alone cannot fix this, since pnpm's dependency *resolution* reads
the registry's published metadata before any patch is applied — only the override mechanism
(which participates in resolution itself) can.

Temporary workaround for both defects — remove once `ai-craft` publishes a real build with a
correctly-rewritten `dependencies` field.

## Objections raised at Phase 0

None. All fixed decisions were verified consistent with the actual state of `../ai-craft` and
`../shield` this session.
