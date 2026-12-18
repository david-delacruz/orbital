# Phase 5 (Hardening for a First Design Partner) Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task using TDD.
> **Design:** `docs/plans/2026-09-10-phase-5-hardening-design-partner-design.md` (full spec, "Decisions Resolved This Session" are settled/non-negotiable). `plan_v1.md`'s Phase 5 section is the accept-line source of truth.

**Goal:** Ship the last leg of v1 scope — README + install guide + a one-command `scripts/demo.sh`, real time-based verdict retention that never breaks the evidence log's hash chain, and a deferred-signing ADR — so a fresh machine goes from `git clone` to a live UI showing three verdicts in under ten minutes, following only the README.

**Architecture:** Two independent, uncoupled work streams: (1) verdict retention — a chain-segment-rotation mechanism added to `packages/core`'s `JsonlAuditStore` + a new `retention.ts` free function, wired into `packages/orchestrator`'s existing scheduler tick and `packages/server`'s existing poll loop, exposed via `charts/orbital/values.yaml`; (2) onboarding — `README.md`, `docs/install-guide.md`, `scripts/demo.sh`, reusing the exact `kind`/Helm/evals-stub command sequence already proven by `evals/scripts/phase4-exit-gate.sh`. A ninth, terminal sub-phase runs `scripts/demo.sh` for real, timed, against a fresh `kind` cluster, and proves `thaamiru-sandbox` was never touched.

**Tech Stack:** TypeScript/Node 22/pnpm workspaces/vitest (unchanged); Helm; `kind`; bash for `scripts/demo.sh`. No new runtime dependency anywhere in this phase — retention uses only Node's built-in `fs`/`path`; no new `docs/decisions/` dependency-ADR is required for that reason (only the pre-approved deferred-signing ADR is new).

**Prerequisites:** Phases 0-4 merged to `main` on `https://github.com/david-delacruz/orbital` (confirmed). `evals/scripts/phase4-exit-gate.sh` + `evals/src/exit-gate-phase4.integration.spec.ts` are the proven reference for every real `kind`/`helm`/`kubectl` command shape used below (read directly, commands reused verbatim where noted).

**Durable Decisions:**
- Retention never mutates the bytes of an already-written, hash-chained `AuditEntry`. It only ever (a) renames a whole live JSONL file wholesale to a frozen, timestamped archive ("rotation"), or (b) deletes a whole archive file once every entry in it is provably past the retention threshold. No entry is ever edited, and no entry's `hash`/`prevHash` is ever recomputed after it was first written.
- Rotation is exposed as an **optional** method on the existing `AuditStore` interface (`rotateIfExpired`), mirroring the precedent already set by `verifyChain()`'s own optional addition — existing `AuditStore` fakes (`packages/orbit-workloads/src/test-helpers.ts`, `evals` fixtures) need zero changes.
- Rotation runs **only** inside `packages/orchestrator` (the evidence log's single writer), chained through `JsonlAuditStore`'s existing per-instance `mutex` so it can never race an in-flight `append()`. `packages/server`'s `VerdictStoreService` stays strictly read-only and never rotates or deletes anything — it only gets a self-healing fix for its incremental `seq` cursor so a rotation doesn't silently stop new verdicts from reaching the UI.
- `scripts/demo.sh` (not repo-root `demo.sh`) — matches `../pulse/scripts/demo.sh`'s own path convention exactly, distinct from `evals/scripts/phase4-exit-gate.sh` (test infra) even though it reuses that script's proven command sequence.
- `docs/install-guide.md` stays a **separate file** from `README.md` (not folded in) — the manual step-by-step path `scripts/demo.sh` automates is long (image builds, cluster create, incident planting, Helm install, port-forward) and would make the README's own quickstart-focused goal unskimmable if inlined. README links to it.
- Demo cluster name is `orbital-demo` — deliberately distinct from `evals/scripts/phase4-exit-gate.sh`'s own `orbital` test cluster, so a developer who has both running (or has run the Phase 4 exit gate before) never has one script's teardown affect the other's cluster.

---

## Codebase Reality Check

**Verified files / surfaces (read in full before writing this plan):**
- `packages/core/src/audit-log/jsonl-store.ts` — `JsonlAuditStore`: per-instance `mutex: Promise<void>` serializes every `append()` call via `.then()` chaining (`this.mutex = this.mutex.then(() => this._doAppend(input))...`); `_readTail()` returns `{seq:1, prevHash:GENESIS_HASH}` when the file **does not exist** — i.e. deleting/renaming the live file away is already, today, a "start a fresh chain" signal with zero code change needed to make the next `append()` begin a new chain.
- `packages/core/src/audit-log/types.ts` — `AuditStore` interface; `verifyChain()` is **already optional** ("Optional so existing `AuditStore` implementers/fakes... remain valid without change") — the exact precedent this plan's new `rotateIfExpired?` follows.
- `packages/server/src/verdict-store.service.ts` — `VerdictStoreService.poll()` currently calls `this.store.read({ fromSeq: this.lastSeq + 1 }, readStats)`; `this.lastSeq` is a monotonically-increasing, file-relative cursor with no rotation-awareness today.
- `packages/orchestrator/src/scheduler.ts` / `main.ts` — `startScheduler(intervalMs, config, heartbeatPath)`'s `setInterval` tick calls `touchHeartbeat()` then fires `triggerRun(config)` **without awaiting it** (fire-and-forget); `main.ts`'s `runInitialAndSchedule()` is the only caller, reading all `ORBITAL_*` env vars itself via `load-config.ts`'s `optionalNumericEnv()`.
- `charts/orbital/values.yaml` / `templates/deployment.yaml` — orchestrator container env block is a flat list of `{ name: ORBITAL_*, value: "{{ .Values.* }}" }` entries; server container mounts the same `evidence-log` emptyDir **read-only**.
- `evals/scripts/phase4-exit-gate.sh` + `evals/src/exit-gate-phase4.integration.spec.ts` — the only proven, real `kind create cluster --name X` → `docker build` → `kind load docker-image` → `kubectl apply` (namespace, model-stubs, 3-of-4 incidents) → `helm upgrade --install` → `kubectl wait` → port-forward → poll `/api/verdicts` sequence this codebase has ever run end-to-end. `afterAll` teardown uses `kind delete cluster --name orbital` explicitly, never a bare command, with an `ORBITAL_EXIT_GATE_KEEP_CLUSTER=1` opt-out — the exact convention this plan's `scripts/demo.sh` reuses (renamed env var, renamed cluster).
- `evals/src/incidents/` real filenames: `cluster-admin-sa.yaml`, `crash-loop-new-image.yaml`, `model-stubs.yaml`, `privileged-pod-appeared.yaml`, `unusual-egress.yaml`. The exit gate deliberately withholds `crash-loop-new-image.yaml` (it needs a periodic scheduler tick to prove periodicity) and applies the other 3 incidents + `model-stubs.yaml` before `helm install`, using the orchestrator's one-time immediate startup run (`main.ts`'s `await triggerRun(runConfig)` before `startScheduler()`) as the fast path to verdicts. This plan's demo reuses exactly that same 3-incident set for the same reason — fastest, already-proven path to 3 verdicts with no wait for a periodic tick.
- `Dockerfile` (root) builds `orbital-orchestrator-server:0.1.0`; `evals/Dockerfile` builds the model-stub image. Root `README.md` does not exist yet (confirmed). `charts/orbital/Chart.yaml` version `0.1.0`. Repo confirmed a real git repo with `origin` = `https://github.com/david-delacruz/orbital.git`, `main` branch, private.
- `docs/decisions/` currently ends at `0005-react-vite-ui.md` — next number is `0006`.

**Existing patterns / constraints confirmed:**
- Every `docs/decisions/` ADR in this repo so far documents a **dependency** choice (the hard rule's literal trigger). This phase's retention design intentionally adds **zero** new dependencies (`fs`/`path` only), so it needs no dependency-ADR — only the pre-approved deferred-signing ADR is required reading-wise.
- `VerdictStoreService`'s own `computeOrchestratorHealth()` already establishes a pure-function/impure-wrapper split (`getOrchestratorHealth()` wraps the pure `computeOrchestratorHealth()`) — this plan's retention age-math follows the identical convention (`shouldRotate`/`shouldDeleteSegment` pure functions, thin `fs`-touching wrappers).
- `scheduler.ts`'s existing `heartbeatPath` parameter already reads its default from `process.env.ORBITAL_HEARTBEAT_PATH` inline in the function signature — this plan's new `retention` parameter follows that identical default-parameter-reads-env convention.

**Pressure points / contradictions:**
- **Real race condition found and designed around:** a naive "rotate via a free function calling `fs.renameSync` directly from the scheduler tick" would NOT be safe — `triggerRun()` is fire-and-forget in `scheduler.ts`, so a prior tick's `appendVerdict()` can still be mid-flight (past its `_readTail()` read, not yet at its `fs.appendFileSync` write) when a later tick's rotation fires, producing an entry whose `prevHash` points to a hash that no longer exists in the (now renamed-away) live file — corrupting the new segment's very first entry. **Resolution:** rotation is a new `JsonlAuditStore` instance method (`rotateIfExpired`) chained through the exact same `this.mutex` promise chain `append()` already uses, so JavaScript's single-threaded execution + the mutex's FIFO `.then()` ordering guarantees rotation and every append (past or future, same instance) are strictly serialized, never interleaved.
- **Real correctness gap found and designed around:** `VerdictStoreService.poll()`'s `read({ fromSeq: this.lastSeq + 1 })` call would, after a rotation resets the live file's `seq` counter to 1, filter out every entry in the new segment forever (all have `seq <= this.lastSeq`), silently freezing the UI's verdict feed. **Resolution:** `poll()` switches to an unranged `read()` (self-filtering by `entry.seq <= this.lastSeq` inline — no added I/O cost, since `read()` already reads+parses the whole file into memory every tick regardless of the `fromSeq` filter) and adds a one-line rotation-detection check (`maxSeqThisRead > 0 && maxSeqThisRead < this.lastSeq` ⇒ reset `this.lastSeq = 0`), self-healing within at most 2 poll ticks (default 4s).

## Living Spec Reconciliation
None — this project's `CLAUDE.md` declares no `living-spec` Doc Targets overlay; `plan_v1.md` and `docs/foundation-v0.1.md` are the durable specs and are read directly, not via a living-spec map.

## Plan-vs-Code Gaps

| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| `JsonlAuditStore` has no notion of file age, rotation, or deletion — evidence grows forever. | Add `rotateIfExpired()` (mutex-serialized instance method) + `pruneExpiredSegments()` (free function over frozen archive files). | In-place deletion from the middle of a hash chain breaks `verifyChain()` for every later entry. | Never edit an existing file's bytes; only whole-file rename (rotate) or whole-file delete (prune), each individually always leaving a fully self-consistent chain. |
| `VerdictStoreService.poll()`'s `lastSeq` cursor assumes the live file's `seq` numbering is monotonic forever. | Retention can reset the live file's `seq` to 1 mid-lifetime. | Silent, permanent UI verdict-feed freeze after the first rotation, undetectable without this fix. | Add rotation-detection + self-heal to `poll()` (P5.3), covered by a dedicated unit test. |
| `AuditStore` interface has no rotation method; `scheduler.ts` receives `config.store: AuditStore` (interface type, not concrete `JsonlAuditStore`). | Scheduler needs to call rotation on the real store instance. | Casting to `JsonlAuditStore` inside `scheduler.ts` would bypass the interface boundary and silently no-op for any future non-`JsonlAuditStore` `AuditStore` implementation. | Add `rotateIfExpired?` to the `AuditStore` interface itself (optional, matching `verifyChain()`'s precedent) so `scheduler.ts` calls it via `config.store.rotateIfExpired?.(...)` — type-safe, and a future fake `AuditStore` simply omits it (no-op via optional chaining). |
| No `README.md` / `docs/install-guide.md` / `scripts/demo.sh` exist. | Create all three. | None — greenfield, no existing content to reconcile. | Standard creation tasks (P5.6-P5.8). |
| `charts/orbital/values.yaml` has no `retention` key; `deployment.yaml`'s orchestrator env block has no retention env var. | Add `retention.maxAgeDays` + `ORBITAL_RETENTION_MAX_AGE_DAYS`. | `helm lint`/`kubeconform` must still pass with the new field present but unset by demo/exit-gate overrides (defaults to the chart's own default). | P5.5 adds the field with a concrete default (`90`) so it renders correctly with zero required overrides, verified via the same `helm lint`/`helm template | kubeconform` invocation `exit-gate-phase4.integration.spec.ts` already proves works. |

## Assumption Ledger

**Proven by code:**
- `_readTail()` treats a missing file as "start fresh at seq=1/GENESIS_HASH" (`jsonl-store.ts` lines 271-279) — rotation-by-rename requires zero change to this method.
- `read()` already reads+parses the entire file on every call regardless of the `fromSeq` filter (`fs.promises.readFile` then `.split('\n')` then per-line `JSON.parse`, filtered after) — switching `VerdictStoreService` to an unranged read adds no new I/O cost.
- `verifyChain()` is already optional on `AuditStore` with documented precedent for exactly this kind of low-risk interface extension.
- `evals/scripts/phase4-exit-gate.sh` + its integration spec are a real, previously-green, independently-run proof that the full `kind`+Helm+model-stub+incident stack works end-to-end — the demo script's command sequence is copied from a proven source, not invented fresh.
- No workspace package's `dist/` is ever rebuilt on the host by any existing script, root `package.json` scripts (`typecheck`/`lint`/`test`/`audit` — confirmed no `build` and no `pre*`/`post*` lifecycle hooks), or `.github/workflows/ci.yml` step — only the root `Dockerfile`'s own build stage does. Empirically confirmed during this revision: removing `packages/core/dist` breaks `pnpm --filter @orbital/orchestrator run typecheck` immediately (`TS2307: Cannot find module '@orbital/core'`); `pnpm -r run build` (no root `"build"` script to collide with) rebuilds all 6 workspace packages cleanly, in correct dependency order, in ~13s.

**Inferred:**
- A `maxAgeDays` default of `90` is a reasonable, low-risk starting point for a compliance-flavored (`PCI-DSS`/`FFIEC`/`SOC 2` fields already exist on `AuditEntry`) product — flagged below as a Recommended Default, not an Open Decision, since it is trivially changeable via `values.yaml` and the accept line does not test any specific retention value.
- Running the retention sweep on every scheduler tick (rather than throttled to e.g. once per real day) is acceptable because the underlying `fs` operations (`readFileSync`/`readdirSync` on a small, already-bounded-by-rotation file/directory) are cheap and idempotent when nothing needs rotating — no additional wall-clock throttling state is needed.

**Needs user confirmation:** None blocking — see Recommended Defaults below for the one non-blocking, easily-revisited default.

## Recommended Defaults
- `retention.maxAgeDays: 90` (values.yaml default) — a reasonable compliance-flavored default; trivially overridable per-install, not tested by the accept line, so left as a Recommended Default rather than an Open Decision.

## Open Decisions
None.

## Fresh Review Resolution
*(pass 1 of 2 automatic PLAN-gate review passes)*

**Accepted findings:**
- **[BLOCKING]** P5.8's `scripts/demo.sh` contained a bare `kubectl config use-context "${KUBECTX}"` call (was around the former line 1279, immediately after `kind create cluster`) that mutated the user's global `kubectl` current-context with no functional purpose — every other command in the script already carries an explicit `--context "${KUBECTX}"`/`--kube-context "${KUBECTX}"` flag, so nothing downstream needed the global switch, and the unscoped mutation directly threatened P5.9's own terminal-safety check (`thaamiru-sandbox` and all other pre-existing contexts byte-identical before/after). Fixed by deleting the line outright (the simpler of the two options the finding offered; no downstream step was found during re-verification that actually needed it).
- **[ADVISORY]** P5.3 Step 1's self-heal test constructed a brand-new `JsonlAuditStore(auditLogPath)` instance (`writer2`) for the post-rotation `append()` call while its own comment claimed this was "exactly what a real orchestrator process does (same instance...)" — a real mismatch. Verified against `packages/orchestrator/src/main.ts:57`: production constructs exactly ONE `JsonlAuditStore` for the entire process lifetime, passed as `runConfig.store` into every scheduler tick. Fixed by reusing the original `writer` instance for the post-rotation `append()` call (true same-instance simulation) and rewriting the comment to cite the exact production evidence, rather than downgrading to a "simulates a process restart" framing that would have been less representative of the real code path this test exists to protect.

**Rejected findings:** None — both findings were valid and addressed as scoped, without expanding into a broader rewrite.

*(pass 2 of 2 automatic PLAN-gate review passes; fixed in a user-approved bounded one-shot cycle outside the normal automatic loop — no 3rd automatic pass runs)*

**Accepted findings:**
- **[BLOCKING]** No host-side `pnpm build` step existed anywhere in this plan. `packages/core/package.json` (and every other workspace package) resolves `main`/`types` to `./dist/...`, a `.gitignore`d, host-build-only artifact that only the root `Dockerfile`'s own build stage ever produces — no phase step, root `package.json` script, or README/install-guide instruction ran a host build. P5.4 adds a brand-new `pruneExpiredSegments` export that `scheduler.ts` imports from `@orbital/core`, so without a host build, P5.4's own test-run steps and P5.9 Step 2's fresh-clone verification sequence would both fail to resolve it. Verified empirically during this revision (removing `packages/core/dist` breaks `pnpm --filter @orbital/orchestrator run typecheck` immediately with `TS2307: Cannot find module '@orbital/core'`) and confirmed `pnpm -r run build` is the correct, side-effect-free fix (root `package.json` has no `"build"` script to collide with; `pnpm -r run build` ran cleanly against this exact repo in ~13s, correct dependency order). Fixed by adding an explicit `pnpm -r run build` step: a new Step 5 in P5.4 (before its "run, verify passes"/"full suite" steps, with subsequent steps renumbered 6-8) and inlined into P5.9 Step 2's fresh-clone command sequence (right after `pnpm install`, before `pnpm typecheck`). Also traced whether `README.md` (P5.6) and `docs/install-guide.md` (P5.7) needed the same fix: README's own "Development" section runs host `pnpm typecheck`/`pnpm test` and did need it (added, plus a verify-grep step confirming it's present in the file); `docs/install-guide.md`'s manual path never runs a bare host `pnpm typecheck`/`test`/`build` — it only builds via Docker (self-contained) or operates via `kind`/`kubectl`/`helm` — so it was traced and confirmed to need no change (documented inline in P5.7 rather than silently skipped).
- **[BLOCKING]** `docs/install-guide.md`'s "Create a cluster" section (P5.7's own file content) still contained a bare `kubectl config use-context kind-orbital-demo` line — the same unscoped-context hazard pass 1 already removed from `scripts/demo.sh`, directly contradicting the same file's own closing-paragraph warning against exactly this pattern. Fixed by deleting the line outright (identical fix shape to pass 1's `demo.sh` fix) — every other command in the file already carries an explicit `--context`/`--kube-context`/`-n`/`--name`, confirmed nothing downstream needed the global context switch.

**Rejected findings:** None — both findings were valid and addressed as scoped. The pass-2 ADVISORY finding (the `time`/`Elapsed` verification-rationale mismatch in P5.9) was explicitly deferred out of scope for this bounded fix cycle, per user approval — left as-is, not resolved here.

---

## Critical-Path Verification Design
*(`VERIFICATION_RIGOR=critical_path` — triggered by the retention mechanism's interaction with the evidence log's hash-chain state machine, an irreversible-if-wrong data-integrity surface.)*

**Behavior contract:**
- `rotateIfExpired(maxAgeMs, now?)`: if the live file's **oldest** surviving entry's `timestamp` is more than `maxAgeMs` older than `now`, atomically rename the live file to `${filePath}.<now-ISO-safe>.rotated.jsonl` and return `{rotated:true, rotatedTo}`; otherwise no-op and return `{rotated:false}`. Never touches file bytes otherwise. Chained through the instance's `mutex` — never runs concurrently with `append()` on the same instance.
- `pruneExpiredSegments(filePath, maxAgeMs, now?)`: for every `${filePath}.*.rotated.jsonl` file in `filePath`'s directory, if that segment's **newest** (last-appended) entry's `timestamp` is more than `maxAgeMs` older than `now`, delete the whole file; otherwise leave it untouched. Never partially rewrites a segment.
- `VerdictStoreService.poll()`: after any rotation, resumes emitting every entry in the new live segment as a normal `'verdict'`/`'orbit-status'` event within at most 2 poll ticks, without ever throwing or silently going quiet.

**Edge-case catalog:**
- Empty/nonexistent live file → `rotateIfExpired` no-op (`{rotated:false}`), no crash.
- All entries in the live file already expired → still rotates (oldest check triggers); new file starts empty, next `append()` begins fresh.
- `maxAgeMs <= 0` (retention disabled) → both functions unconditionally no-op.
- A segment file with zero parseable entries (fully corrupt) → `pruneExpiredSegments` never deletes it blindly (guarded: `if (segmentEntries.length === 0) continue`) — avoids destroying data we can't prove is expired.
- Rotation fires while `VerdictStoreService` has `lastSeq = 0` (fresh service start, nothing polled yet) → the `maxSeqThisRead > 0 && maxSeqThisRead < this.lastSeq` guard is false (since `this.lastSeq` is already 0), no spurious reset.
- Two rapid rotations before `pruneExpiredSegments` ever runs → each produces its own independently-named, independently-valid archive file; prune sweeps all matching segments every tick, order-independent.

**Provable properties:**
1. No `AuditEntry`'s `hash`/`prevHash`/any other field is ever rewritten after being first appended, anywhere in this phase's code.
2. A rotated segment's `new JsonlAuditStore(segmentPath, {readOnly:true}).verifyChain()` result is byte-identical to what `verifyChain()` on the live file would have returned immediately before rotation (rename preserves bytes exactly).
3. The next `append()` after a rotation always produces a first entry with `prevHash === GENESIS_HASH` in the (recreated) live file.
4. `rotateIfExpired()` and `_doAppend()` on the same `JsonlAuditStore` instance never execute with overlapping critical sections (mutex FIFO ordering).
5. `pruneExpiredSegments()` only ever unlinks a file when **every** entry in it (verified via its last, i.e. newest, entry) is provably older than `maxAgeMs`.
6. `VerdictStoreService` reaches eventual consistency (all live entries reflected in its cache) within a bounded number of ticks (2) after any rotation, with no unbounded silent gap.

**Purity boundary map:**
- Pure: `shouldRotate(oldestTimestamp, maxAgeMs, nowMs): boolean`, `shouldDeleteSegment(newestTimestamp, maxAgeMs, nowMs): boolean` — both plain timestamp arithmetic, zero I/O, directly unit-testable.
- Impure (thin wrappers only): `JsonlAuditStore._doRotateIfExpired()` (reads the live file, calls `shouldRotate`, `fs.renameSync`), `pruneExpiredSegments()` (`fs.readdirSync`/`fs.readFileSync`/`fs.unlinkSync`, calls `shouldDeleteSegment` per segment), `VerdictStoreService.poll()`'s rotation-reset line (pure comparison, but lives inside an already-impure method).

**Verification strategy:** Unit tests only (no live cluster needed — retention is pure filesystem logic against real temp files, not cluster-dependent); listed per task below. The accept line's own live proof (P5.9) exercises the onboarding path, not retention (a 10-minute demo run never crosses a 90-day threshold) — this is stated explicitly, not silently assumed.

---

## Live Verification Strategy
*(for `scripts/demo.sh`, P5.8-P5.9 — a real, timed, production-like run, not a replay or estimate)*

- **Harness manifest:** `scripts/demo.sh` itself is the harness; no separate manifest file needed (it is a single, self-contained, idempotent script).
- **Setup:** `kind create cluster --name orbital-demo`, then `docker build` (root `Dockerfile` + `evals/Dockerfile`), `kind load docker-image` (both images), `kubectl --context kind-orbital-demo apply` (namespace + model-stubs + 3 incidents), `helm --kube-context kind-orbital-demo upgrade --install orbital charts/orbital -n orbital -f /tmp/orbital-demo-values.yaml`.
- **Health:** `kubectl --context kind-orbital-demo wait --for=condition=Available deployment/{local-triage-stub,byo-verdict-stub}` (90s timeout) and `deployment/orchestrator` (180s timeout), each with a `kubectl logs` tail dumped to stderr on timeout.
- **Seed:** the 3 incident manifests (`cluster-admin-sa.yaml`, `privileged-pod-appeared.yaml`, `unusual-egress.yaml`) + `model-stubs.yaml`, applied before `helm install` (same ordering `phase4-exit-gate.sh` proved works — the orchestrator's one-time immediate startup run discovers them without waiting for a periodic tick).
- **Reset/cleanup:** `trap cleanup EXIT` → `kind delete cluster --name orbital-demo` unless `ORBITAL_DEMO_KEEP_CLUSTER=1`.
- **First-party boundary:** `orbital-orchestrator-server:0.1.0` (this repo's own `Dockerfile`) and `orbital-evals-stub:0.1.0` (this repo's own `evals/Dockerfile`, the SAME stub images the Phase 4 exit gate already uses — "no new mocking," per the design doc's own Data Flow section) are first-party. `docker`, `kind`, `helm`, `kubectl` binaries are external infra dependencies, never mocked.
- **Named proof scenario:**
  - **Given** a machine with only the README's listed prerequisites installed (Docker running, `kind`/`helm`/`kubectl`/Node 22/pnpm on `PATH`) and a fresh `git clone` of this repo,
  - **When** `./scripts/demo.sh` is run with no arguments,
  - **Then** a browser opens on `http://localhost:18080` showing at least 3 verdicts, and the script's own printed elapsed-time line reports a value at or under 600 seconds — measured with a real wall-clock `date +%s` delta inside the script itself, not estimated.
- **Stress profile:** not applicable (single-run onboarding proof, not a load/throughput test).

---

## Phase Dependency Map
- P5.0: no dependencies (pure docs). Creates `docs/decisions/0006-signed-evidence-export-deferred.md`.
- P5.1: no dependencies. Creates `AuditStore.rotateIfExpired?` + `JsonlAuditStore` implementation. Enables P5.2, P5.4.
- P5.2: depends on P5.1 (uses the same `.rotated.jsonl` naming convention). Creates `packages/core/src/audit-log/retention.ts`. Enables P5.4.
- P5.3: depends on P5.1 (rotation must exist for the self-heal fix to be meaningfully testable, though the fix itself is independent code). Enables P5.9 (UI never silently freezes).
- P5.4: depends on P5.1 + P5.2. Wires `scheduler.ts`/`main.ts`. Enables P5.5, P5.9.
- P5.5: depends on P5.4 (env var name must exist first). Wires `values.yaml`/`deployment.yaml`. Enables P5.9.
- P5.6, P5.7: no dependencies (docs). Enable P5.8 (demo.sh's own output messages reference them).
- P5.8: depends on P5.6, P5.7 (README/install-guide referenced by demo.sh's own messaging) and indirectly on P5.5 (chart must accept a real install). Creates `scripts/demo.sh`. Enables P5.9.
- P5.9: depends on all prior phases. Terminal — proves the literal accept line.

## Phase Plan

### P5.0 — Deferred signed-evidence-export ADR
*(strategy: mvp_first — single artifact, no code)*

**Objective:** Record the intentional deferral decision so the rationale survives, per the design doc's pre-approved resolution.

**Inputs:** `docs/plans/2026-09-10-phase-5-hardening-design-partner-design.md` §"Decisions Resolved This Session" item 1; `../shield/packages/policy-signing`'s public shape (read-only reference — file/function names only, never import or copy code, per `orbital/CLAUDE.md`'s hard rule).

**Files:**
- Create: `docs/decisions/0006-signed-evidence-export-deferred.md`

**Allowed scope:** this one file only.
**Out-of-scope drift:** do not write any signing code anywhere in `packages/core` or elsewhere this phase.

**Step 1 — read `../shield/packages/policy-signing`'s public surface (read-only):**
Run: `ls ../shield/packages/policy-signing/src` and skim the exported function/file names only (e.g. `sign-artifact.ts`, `verify-artifact.ts`, `file-signer.ts`, `file-verifier.ts`, `keygen.ts`, `attest-tool-manifest.ts`) — do not open implementation internals beyond what's needed to name the pattern honestly in the ADR.

**Step 2 — write the ADR:**
```markdown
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
```

**Step 3 — verify:**
Run: `ls docs/decisions/0006-signed-evidence-export-deferred.md && grep -c "^## " docs/decisions/0006-signed-evidence-export-deferred.md`
Expected: file exists, at least 4 `##` sections (Context, Decision, Rejected alternatives, Consequences).

**Step 4 — commit:**
```bash
git add docs/decisions/0006-signed-evidence-export-deferred.md
git commit -m "docs: ADR 0006 — defer signed evidence export, record intended shape"
```

**Required checks:** Step 3's grep.
**Checkpoint type:** none (AFK).
**Exit criteria:** ADR file exists with all 4 sections; no code changed.

---

### P5.1 — `JsonlAuditStore.rotateIfExpired()` + `AuditStore.rotateIfExpired?`
*(strategy: incremental — interface first, then implementation, then tests)*

**Objective:** Add a mutex-serialized, chain-safe rotation method to `JsonlAuditStore`, exposed as an optional `AuditStore` interface method.

**Files:**
- Modify: `packages/core/src/audit-log/types.ts`
- Modify: `packages/core/src/audit-log/jsonl-store.ts`
- Modify: `packages/core/src/audit-log/index.spec.ts` (add tests; existing tests must stay green)

**Allowed scope:** these 3 files only.
**Out-of-scope drift:** do not touch `append()`/`read()`/`verifyChain()`'s existing logic beyond what's needed to add the new method alongside them.

**Step 1 — write the failing tests** (append to `packages/core/src/audit-log/index.spec.ts`, near the existing `verifyChain` tests). **Verified against the real file:** it already declares a module-level `let tmpFile: string;` (reset per-test in the existing `beforeEach`, removed in `afterEach` along with `${tmpFile}.lock`) and a `makeInput(overrides: Partial<AuditEntryInput> = {}): AuditEntryInput` helper — reuse both **exactly as they already exist**, do not redeclare either. The existing `afterEach` only removes `tmpFile`/`${tmpFile}.lock`, so any test that produces an *additional* file (a rotated archive segment) must clean that extra file up itself:
```typescript
// --- rotateIfExpired() -------------------------------------------------------
// Reuses this file's own existing `tmpFile` (module-level `let`, reset per test by the
// existing beforeEach/afterEach above) and `makeInput()` helper — both already defined at the
// top of this file, unchanged. Tests below that create an EXTRA file beyond `tmpFile` itself
// (a rotated archive segment) remove it explicitly in their own body.

test('rotateIfExpired() no-ops when the oldest entry is younger than maxAgeMs', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ timestamp: new Date().toISOString() }));
  const result = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90); // 90 days
  expect(result).toEqual({ rotated: false });
  expect(fs.existsSync(tmpFile)).toBe(true);
});

test('rotateIfExpired() renames the live file once the oldest entry exceeds maxAgeMs, and the archived segment still verifies', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString(); // 100 days ago
  await store.append(makeInput({ timestamp: old }));
  await store.append(makeInput({ timestamp: new Date().toISOString() }));

  const result = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90); // 90-day threshold
  expect(result.rotated).toBe(true);
  expect(result.rotatedTo).toBeDefined();
  expect(fs.existsSync(tmpFile)).toBe(false); // live path renamed away

  try {
    const archived = new JsonlAuditStore(result.rotatedTo!, { readOnly: true });
    const verify = await archived.verifyChain();
    expect(verify).toEqual({ valid: true, corruptionDetected: false }); // unchanged chain, still valid
  } finally {
    fs.rmSync(result.rotatedTo!, { force: true }); // extra file beyond tmpFile — not covered by the shared afterEach
  }
});

test('rotateIfExpired() then append() starts a brand-new chain at seq=1/GENESIS_HASH', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString();
  await store.append(makeInput({ timestamp: old }));
  const rotateResult = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90);

  const entry = await store.append(makeInput({ timestamp: new Date().toISOString() }));
  expect(entry.seq).toBe(1);
  expect(entry.prevHash).toBe(GENESIS_HASH);
  fs.rmSync(rotateResult.rotatedTo!, { force: true });
});

test('rotateIfExpired() is a no-op when maxAgeMs<=0 (retention disabled)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ timestamp: new Date(0).toISOString() })); // 1970 — always "expired"
  const result = await store.rotateIfExpired(0);
  expect(result).toEqual({ rotated: false });
});

test('rotateIfExpired() never interleaves with a concurrently-queued append() (mutex-serialized)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString();
  await store.append(makeInput({ timestamp: old }));
  // Fire both concurrently — the mutex must serialize them, never corrupt the result. JS
  // evaluates both call expressions synchronously left-to-right before Promise.all does
  // anything async, so rotateIfExpired()'s mutex slot is always enqueued strictly before this
  // append()'s — deterministic: rotation happens, then the append lands in the freshly-emptied
  // (recreated) file.
  const [rotateResult] = await Promise.all([
    store.rotateIfExpired(1000 * 60 * 60 * 24 * 90),
    store.append(makeInput({ timestamp: new Date().toISOString() })),
  ]);
  expect(rotateResult.rotated).toBe(true);
  const liveStore = new JsonlAuditStore(tmpFile, { readOnly: true });
  const verify = await liveStore.verifyChain();
  expect(verify.valid).toBe(true);
  if (rotateResult.rotatedTo) fs.rmSync(rotateResult.rotatedTo, { force: true }); // extra file
});
```

**Step 2 — run, verify fails:**
Run: `pnpm --filter @orbital/core exec vitest run src/audit-log/index.spec.ts -t "rotateIfExpired"`
Expected: FAIL — `store.rotateIfExpired is not a function`.

**Step 3 — add the optional interface method** (`packages/core/src/audit-log/types.ts`, in `AuditStore`):
```typescript
export interface AuditStore {
  append(entry: AuditEntryInput): Promise<AuditEntry>;
  read(range?: AuditRange): AsyncIterable<AuditEntry>;
  verifyChain(): Promise<{ valid: boolean; brokenAt?: number; corruptionDetected?: boolean }>;
  /**
   * Time-based retention: renames the live file wholesale to a frozen, timestamped archive
   * segment once its OLDEST surviving entry is older than maxAgeMs, so the next append() starts
   * a brand-new chain at GENESIS_HASH — never edits any entry's hash/prevHash in place (see
   * jsonl-store.ts's JsonlAuditStore.rotateIfExpired doc comment for the full rationale).
   * Optional so existing AuditStore implementers/fakes (matching verifyChain()'s own precedent)
   * remain valid without change; a fake that omits it is simply never rotated.
   */
  rotateIfExpired?(maxAgeMs: number, now?: number): Promise<{ rotated: boolean; rotatedTo?: string }>;
}
```

**Step 4 — implement in `jsonl-store.ts`** (add near `append()`/`_doAppend()`, reusing the same mutex field):
```typescript
export interface RotateResult { rotated: boolean; rotatedTo?: string; }

/** Pure — no I/O. See rotateIfExpired()'s own doc comment for the full chain-safety rationale. */
export function shouldRotate(oldestEntryTimestamp: string, maxAgeMs: number, nowMs: number): boolean {
  if (maxAgeMs <= 0) return false;
  return nowMs - new Date(oldestEntryTimestamp).getTime() > maxAgeMs;
}
```
Inside the `JsonlAuditStore` class, alongside `append()`:
```typescript
  /**
   * Time-based retention rotation. Chained through the SAME `this.mutex` promise chain as
   * append() (see the class's own mutex doc comment) so a rotation can never race an in-flight
   * _doAppend() on this instance -- JavaScript's single-threaded execution plus the mutex's
   * FIFO .then() ordering guarantees strict serialization, never interleaving. Never edits any
   * existing entry's bytes: only a whole-file fs.renameSync() when triggered, otherwise a no-op.
   * The renamed-away live path is picked back up automatically by the NEXT append()'s
   * _readTail() (already treats a missing file as "start fresh at seq=1/GENESIS_HASH" -- no
   * change needed there).
   */
  async rotateIfExpired(maxAgeMs: number, now: number = Date.now()): Promise<RotateResult> {
    let resolveSlot!: (r: RotateResult) => void;
    let rejectSlot!: (err: unknown) => void;
    const result = new Promise<RotateResult>((res, rej) => { resolveSlot = res; rejectSlot = rej; });
    this.mutex = this.mutex
      .then(() => this._doRotateIfExpired(maxAgeMs, now))
      .then(resolveSlot, rejectSlot)
      .catch(() => undefined);
    return result;
  }

  private _doRotateIfExpired(maxAgeMs: number, now: number): RotateResult {
    if (maxAgeMs <= 0) return { rotated: false };
    if (!fs.existsSync(this.filePath)) return { rotated: false };
    const content = fs.readFileSync(this.filePath, 'utf8');
    const lines = content.split('\n').filter((l) => l.trim());
    let oldestTimestamp: string | undefined;
    for (const line of lines) {
      try {
        oldestTimestamp = (JSON.parse(line) as AuditEntry).timestamp;
        break; // first parseable line is the oldest surviving entry
      } catch {
        continue; // tolerate a corrupt leading line, matching read()'s own skip contract
      }
    }
    if (!oldestTimestamp || !shouldRotate(oldestTimestamp, maxAgeMs, now)) return { rotated: false };
    const rotatedTo = `${this.filePath}.${new Date(now).toISOString().replace(/[:.]/g, '-')}.rotated.jsonl`;
    fs.renameSync(this.filePath, rotatedTo);
    return { rotated: true, rotatedTo };
  }
```
Add `rotateIfExpired` and `shouldRotate` to the file's existing top-level exports (they're already `export`-prefixed above; no barrel change needed here since `audit-log/index.ts` already does `export * from './jsonl-store'`).

**Step 5 — run, verify passes:**
Run: `pnpm --filter @orbital/core exec vitest run src/audit-log/index.spec.ts -t "rotateIfExpired"`
Expected: PASS, all 5 new tests green.

**Step 6 — run full core suite (no regressions):**
Run: `pnpm --filter @orbital/core test`
Expected: PASS, all prior tests still green plus the 5 new ones.

**Step 7 — commit:**
```bash
git add packages/core/src/audit-log/types.ts packages/core/src/audit-log/jsonl-store.ts packages/core/src/audit-log/index.spec.ts
git commit -m "feat(core): mutex-serialized JsonlAuditStore.rotateIfExpired() for chain-safe retention"
```

**Required checks:** Steps 5, 6.
**Checkpoint type:** none (AFK).
**Exit criteria:** `pnpm --filter @orbital/core test` exits 0; a rotated segment's own `verifyChain()` is provably unaffected (Step 1's second test).

---

### P5.2 — `pruneExpiredSegments()` (archive deletion)
*(strategy: incremental)*

**Objective:** Delete whole archived segment files once every entry in them is provably past the retention threshold — never a partial rewrite.

**Files:**
- Create: `packages/core/src/audit-log/retention.ts`
- Create: `packages/core/src/audit-log/retention.spec.ts`
- Modify: `packages/core/src/audit-log/index.ts` (barrel export)

**Allowed scope:** these 3 files only.

**Step 1 — write the failing tests** (`packages/core/src/audit-log/retention.spec.ts`):
```typescript
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JsonlAuditStore } from './jsonl-store';
import { pruneExpiredSegments, shouldDeleteSegment } from './retention';

const DAY_MS = 1000 * 60 * 60 * 24;

function tmpFile(): string {
  return path.join(os.tmpdir(), `orbital-retention-test-${Date.now()}-${Math.random()}.jsonl`);
}
function makeInput(timestamp: string) {
  return { timestamp, actor: 'test', tool: 'test.tool', args: {}, decision: 'log' as const };
}

describe('shouldDeleteSegment (pure)', () => {
  test('true when the newest entry timestamp exceeds maxAgeMs', () => {
    const now = Date.now();
    expect(shouldDeleteSegment(new Date(now - 100 * DAY_MS).toISOString(), 90 * DAY_MS, now)).toBe(true);
  });
  test('false when the newest entry timestamp is within maxAgeMs', () => {
    const now = Date.now();
    expect(shouldDeleteSegment(new Date(now - 10 * DAY_MS).toISOString(), 90 * DAY_MS, now)).toBe(false);
  });
  test('false when maxAgeMs<=0 (retention disabled)', () => {
    expect(shouldDeleteSegment(new Date(0).toISOString(), 0, Date.now())).toBe(false);
  });
});

describe('pruneExpiredSegments', () => {
  let filePath: string;
  const segmentPaths: string[] = [];

  beforeEach(() => { filePath = tmpFile(); });
  afterEach(() => {
    fs.rmSync(filePath, { force: true });
    for (const p of segmentPaths.splice(0)) fs.rmSync(p, { force: true });
  });

  test('deletes a segment whose newest entry is older than maxAgeMs, leaves a fresh one untouched', async () => {
    const now = Date.now();
    const oldSegment = `${filePath}.old.rotated.jsonl`;
    const freshSegment = `${filePath}.fresh.rotated.jsonl`;
    fs.writeFileSync(oldSegment, JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(now - 100 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n');
    fs.writeFileSync(freshSegment, JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(now - 10 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n');
    segmentPaths.push(oldSegment, freshSegment);

    const result = pruneExpiredSegments(filePath, 90 * DAY_MS, now);
    expect(result.segmentsDeleted).toEqual([oldSegment]);
    expect(fs.existsSync(oldSegment)).toBe(false);
    expect(fs.existsSync(freshSegment)).toBe(true);
  });

  test('never deletes a segment with zero parseable entries (unproven age)', () => {
    const corrupt = `${filePath}.corrupt.rotated.jsonl`;
    fs.writeFileSync(corrupt, 'not valid json\n');
    segmentPaths.push(corrupt);
    const result = pruneExpiredSegments(filePath, 1, Date.now());
    expect(result.segmentsDeleted).toEqual([]);
    expect(fs.existsSync(corrupt)).toBe(true);
  });

  test('no-op when maxAgeMs<=0', () => {
    const seg = `${filePath}.x.rotated.jsonl`;
    fs.writeFileSync(seg, JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(0).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n');
    segmentPaths.push(seg);
    expect(pruneExpiredSegments(filePath, 0, Date.now()).segmentsDeleted).toEqual([]);
  });

  test('end-to-end: rotateIfExpired() then pruneExpiredSegments() together remove genuinely expired data', async () => {
    const store = new JsonlAuditStore(filePath);
    const veryOld = new Date(Date.now() - 200 * DAY_MS).toISOString();
    await store.append(makeInput(veryOld));
    const rotateResult = await store.rotateIfExpired(90 * DAY_MS);
    expect(rotateResult.rotated).toBe(true);
    segmentPaths.push(rotateResult.rotatedTo!);

    const pruneResult = pruneExpiredSegments(filePath, 90 * DAY_MS);
    expect(pruneResult.segmentsDeleted).toEqual([rotateResult.rotatedTo]);
    expect(fs.existsSync(rotateResult.rotatedTo!)).toBe(false);
  });
});
```

**Step 2 — run, verify fails:**
Run: `pnpm --filter @orbital/core exec vitest run src/audit-log/retention.spec.ts`
Expected: FAIL — `Cannot find module './retention'`.

**Step 3 — implement** (`packages/core/src/audit-log/retention.ts`):
```typescript
import * as fs from 'fs';
import * as path from 'path';
import { AuditEntry } from './types';

export interface PruneResult { segmentsDeleted: string[]; }

/** Pure — no I/O. Mirrors shouldRotate() in jsonl-store.ts's own age-math shape. */
export function shouldDeleteSegment(newestEntryTimestamp: string, maxAgeMs: number, nowMs: number): boolean {
  if (maxAgeMs <= 0) return false;
  return nowMs - new Date(newestEntryTimestamp).getTime() > maxAgeMs;
}

function readEntriesSync(filePath: string): AuditEntry[] {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'ENOENT') return [];
    throw err;
  }
  const entries: AuditEntry[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as AuditEntry);
    } catch {
      // Tolerated -- same skip-corrupt-lines contract as JsonlAuditStore.read(). A segment
      // with NO parseable entries is separately guarded below (never deleted blindly).
    }
  }
  return entries;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deletes whole `${filePath}.*.rotated.jsonl` archive segments (produced by
 * JsonlAuditStore.rotateIfExpired(), see jsonl-store.ts) once every entry in a segment is
 * provably older than maxAgeMs -- checked via the segment's NEWEST (last, since entries are
 * appended in non-decreasing timestamp order) entry, so "newest exceeds the threshold" implies
 * every earlier entry in the same file does too. Never partially rewrites a segment: a file is
 * either left fully intact or deleted in full. Operates only on already-rotated, frozen
 * segments -- never touches the live file at `filePath` itself (that's rotateIfExpired()'s job).
 * A segment with zero parseable entries is never deleted (its age cannot be proven).
 */
export function pruneExpiredSegments(
  filePath: string,
  maxAgeMs: number,
  now: number = Date.now(),
): PruneResult {
  const result: PruneResult = { segmentsDeleted: [] };
  if (maxAgeMs <= 0) return result;

  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  let dirEntries: string[];
  try {
    dirEntries = fs.readdirSync(dir);
  } catch {
    return result; // directory not readable -- nothing more to do
  }
  const segmentPattern = new RegExp(`^${escapeRegExp(base)}\\..+\\.rotated\\.jsonl$`);
  for (const name of dirEntries.sort()) {
    if (!segmentPattern.test(name)) continue;
    const segmentPath = path.join(dir, name);
    const entries = readEntriesSync(segmentPath);
    if (entries.length === 0) continue; // unproven age -- never delete blindly
    const newest = entries[entries.length - 1]!;
    if (shouldDeleteSegment(newest.timestamp, maxAgeMs, now)) {
      fs.unlinkSync(segmentPath);
      result.segmentsDeleted.push(segmentPath);
    }
  }
  return result;
}
```

**Step 4 — barrel export** (`packages/core/src/audit-log/index.ts`):
```typescript
export * from './types';
export * from './hash';
export * from './jsonl-store';
export * from './logger';
export * from './evidence';
export * from './retention';
```

**Step 5 — run, verify passes:**
Run: `pnpm --filter @orbital/core exec vitest run src/audit-log/retention.spec.ts`
Expected: PASS, all tests green.

**Step 6 — full core suite:**
Run: `pnpm --filter @orbital/core test && pnpm --filter @orbital/core typecheck`
Expected: both exit 0.

**Step 7 — commit:**
```bash
git add packages/core/src/audit-log/retention.ts packages/core/src/audit-log/retention.spec.ts packages/core/src/audit-log/index.ts
git commit -m "feat(core): pruneExpiredSegments() — whole-file deletion of expired archived evidence segments"
```

**Required checks:** Steps 5, 6.
**Checkpoint type:** none (AFK).
**Exit criteria:** `pnpm --filter @orbital/core test` and `typecheck` both exit 0; `pruneExpiredSegments` is exported from `@orbital/core`.

---

### P5.3 — `VerdictStoreService` rotation self-heal
*(strategy: incremental)*

**Objective:** Ensure a live-file rotation never permanently freezes the UI's verdict feed.

**Files:**
- Modify: `packages/server/src/verdict-store.service.ts`
- Modify: `packages/server/src/verdict-store.service.spec.ts`

**Allowed scope:** these 2 files only. Do not touch `HealthController`/`VerdictsController`.

**Step 1 — write the failing test** (append to `verdict-store.service.spec.ts`, inside the existing `describe('VerdictStoreService', ...)` block, reusing its existing `auditLogPath`/`store` `beforeEach` — `store` is already constructed as `new VerdictStoreService(auditLogPath, 50)`, a real 50ms poll interval). **Verified against the real file:** every existing test in this `describe` block calls `await store.onModuleInit()` directly (never a private-method cast) and, when a SECOND poll tick's worth of real time is needed, uses `await new Promise((r) => setTimeout(r, 150))` (3x the 50ms interval) to let the service's own internal `setInterval` pick up filesystem changes — this test follows that exact, already-proven idiom instead of reaching into the private `poll()` method:
```typescript
test('self-heals within a few poll ticks after the live file is rotated away and a fresh chain restarts at seq=1', async () => {
  const writer = new JsonlAuditStore(auditLogPath);
  await appendVerdict(writer, makeVerdict({ id: 'VRD-before-rotation' }));
  await store.onModuleInit(); // first poll — picks up VRD-before-rotation, starts the internal 50ms timer
  expect(store.list().map((v) => v.id)).toEqual(['VRD-before-rotation']);

  // Simulate rotateIfExpired() (packages/core, P5.1): rename the live file away wholesale.
  fs.renameSync(auditLogPath, `${auditLogPath}.archived.rotated.jsonl`);
  // The next append() on the SAME `writer` instance (reused, not a new JsonlAuditStore) restarts
  // the chain at seq=1 in a freshly-recreated file — exactly what a real orchestrator process
  // does: packages/orchestrator/src/main.ts constructs exactly ONE JsonlAuditStore for the
  // entire process lifetime (`const store = new JsonlAuditStore(...)`, passed as
  // `runConfig.store` into every scheduler tick), so rotateIfExpired() and every subsequent
  // append() always run mutex-serialized through that one instance, never a fresh one (see P5.1).
  await appendVerdict(writer, makeVerdict({ id: 'VRD-after-rotation' }));

  await new Promise((r) => setTimeout(r, 150)); // > 2 poll intervals (50ms each) — let the internal timer fire

  const ids = store.list().map((v) => v.id);
  expect(ids).toContain('VRD-before-rotation'); // never lost from the in-memory cache
  expect(ids).toContain('VRD-after-rotation'); // new segment's entries are NOT silently dropped forever

  fs.rmSync(`${auditLogPath}.archived.rotated.jsonl`, { force: true }); // extra file — not covered by the shared afterEach
});
```

**Step 2 — run, verify fails:**
Run: `pnpm --filter @orbital/server exec vitest run src/verdict-store.service.spec.ts -t "self-heals"`
Expected: FAIL — `VRD-after-rotation` missing from `store.list()` (the pre-fix `read({fromSeq})` call permanently filters out every post-rotation entry with `seq <= this.lastSeq`).

**Step 3 — implement the fix** (`packages/server/src/verdict-store.service.ts`, inside `poll()`, replacing the existing `for await (const entry of this.store.read({ fromSeq: this.lastSeq + 1 }, readStats))` block):
```typescript
      const touchedOrbits = new Set<string>();
      const readStats: ReadStats = { skippedLines: 0 };
      let maxSeqThisRead = 0;
      // REM-style: unranged read (not { fromSeq: this.lastSeq + 1 }) so a retention-sweep
      // rotation (JsonlAuditStore.rotateIfExpired(), packages/core) that resets the live
      // file's seq counter back to 1 is DETECTABLE here -- a ranged read would silently filter
      // out every post-rotation entry forever, since they'd all have seq <= a now-stale
      // this.lastSeq. No added I/O cost: read() already reads+parses the whole file into
      // memory on every call regardless of the range filter (see jsonl-store.ts's read()), so
      // self-filtering inline below is exactly as cheap as the range-filtered version was.
      for await (const entry of this.store.read(undefined, readStats)) {
        maxSeqThisRead = Math.max(maxSeqThisRead, entry.seq);
        if (entry.seq <= this.lastSeq) continue; // already processed in a prior tick
        if (entry.seq > this.lastSeq + 1) {
          this.skippedEntryCount += entry.seq - this.lastSeq - 1;
          this.lastSkipAt = new Date().toISOString();
        }
        this.lastSeq = entry.seq;
        this.lastEntryAt = entry.timestamp;
        if (entry.tool !== 'verdict.append') continue;
        let verdict: Verdict;
        try {
          verdict = parseVerdictFromEntry(entry);
        } catch (err) {
          console.error(`[server] skipping unparseable verdict entry seq=${entry.seq}:`, err);
          continue;
        }
        if (!this.cache.has(verdict.id)) this.order.unshift(verdict.id);
        this.cache.set(verdict.id, verdict);
        for (const timelineEntry of verdict.timeline) touchedOrbits.add(timelineEntry.orbit);
        for (const listener of this.listeners) listener({ type: 'verdict', verdict });
      }
      // Rotation-detection self-heal: if this tick's live file has a LOWER max seq than we've
      // already advanced past, the file identity changed underneath us (a retention-sweep
      // rotation renamed the old file away and a fresh chain restarted at seq=1) -- reset the
      // cursor so the NEXT tick reprocesses the new segment's entries as fresh, instead of
      // silently filtering every one of them out forever via a stale, now-meaningless lastSeq.
      // maxSeqThisRead===0 means the file doesn't exist yet (rotation just fired, no new
      // append() has landed) -- nothing to reset to yet, next tick will catch it once one has.
      if (maxSeqThisRead > 0 && maxSeqThisRead < this.lastSeq) {
        this.lastSeq = 0;
      }
```

**Step 4 — run, verify passes:**
Run: `pnpm --filter @orbital/server exec vitest run src/verdict-store.service.spec.ts`
Expected: PASS, all tests (existing + new) green.

**Step 5 — full server suite:**
Run: `pnpm --filter @orbital/server test && pnpm --filter @orbital/server typecheck`
Expected: both exit 0.

**Step 6 — commit:**
```bash
git add packages/server/src/verdict-store.service.ts packages/server/src/verdict-store.service.spec.ts
git commit -m "fix(server): VerdictStoreService self-heals after a retention-sweep rotation resets seq"
```

**Required checks:** Steps 4, 5.
**Checkpoint type:** none (AFK).
**Exit criteria:** `pnpm --filter @orbital/server test` exits 0; the self-heal test passes deterministically (not flaky — re-run 3x to confirm: `for i in 1 2 3; do pnpm --filter @orbital/server exec vitest run src/verdict-store.service.spec.ts -t "self-heals"; done`).

---

### P5.4 — Wire retention into `packages/orchestrator`'s scheduler
*(strategy: incremental)*

**Objective:** Call `rotateIfExpired`/`pruneExpiredSegments` from the existing scheduler tick, reading the threshold from a new env var.

**Files:**
- Modify: `packages/orchestrator/src/scheduler.ts`
- Modify: `packages/orchestrator/src/scheduler.spec.ts`
- Modify: `packages/orchestrator/src/main.ts`

**Allowed scope:** these 3 files only.

**Step 1 — write the failing tests** (append to `scheduler.spec.ts`, inside the existing `describe('startScheduler', ...)` block, reusing its existing fake-timer `beforeEach`/`afterEach`). **Design note (verified, not assumed):** no existing test anywhere in this repo spies on `@orbital/core`'s exports via `vi.spyOn(namespaceImport, 'fn')` — unlike `runModule`/`heartbeatModule` (local, same-package relative imports, which Vitest's own transform makes mockable), `@orbital/core` is an external workspace package's pre-built `dist/` output, and spying on a real ESM namespace import of an external package is not a pattern this codebase has proven safe. Instead of mocking `pruneExpiredSegments`, these tests let the REAL function run against real temp files and assert its real, observable filesystem side effect (a genuinely expired segment file is actually deleted) — only `rotateIfExpired` (a method on a locally-constructed fake `store` object literal, not a module export) is mocked, which is the same safe, already-used pattern as `fakeConfig = {} as never` elsewhere in this file:
```typescript
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// (add to existing imports at top of file, alongside the existing vitest/runModule/heartbeatModule/startScheduler imports)

test('calls rotateIfExpired and actually prunes an expired archived segment once per tick when retention.maxAgeMs > 0', async () => {
  vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
    runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
  });
  const auditLogPath = path.join(os.tmpdir(), `orbital-scheduler-retention-test-${Date.now()}-${Math.random()}.jsonl`);
  const expiredSegment = `${auditLogPath}.old.rotated.jsonl`;
  const oldTimestamp = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString(); // 100 days ago
  fs.writeFileSync(expiredSegment, JSON.stringify({
    seq: 1, hash: 'h', prevHash: 'p', timestamp: oldTimestamp, actor: 'a', tool: 't', args: {}, decision: 'log',
  }) + '\n');
  const rotateSpy = vi.fn().mockResolvedValue({ rotated: false });
  const fakeConfig = { store: { rotateIfExpired: rotateSpy } } as never;

  const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
    auditLogPath, maxAgeMs: 1000 * 60 * 60 * 24 * 90, // 90-day threshold
  });
  await vi.advanceTimersByTimeAsync(1000);
  stop();

  expect(rotateSpy).toHaveBeenCalledWith(1000 * 60 * 60 * 24 * 90);
  expect(fs.existsSync(expiredSegment)).toBe(false); // the real pruneExpiredSegments() actually deleted it
});

test('never touches rotateIfExpired or any archived segment when retention.maxAgeMs<=0 (default)', async () => {
  vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
    runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
  });
  const rotateSpy = vi.fn().mockResolvedValue({ rotated: false });
  const { stop } = startScheduler(1000, { store: { rotateIfExpired: rotateSpy } } as never); // no retention param -- defaults to maxAgeMs:0
  await vi.advanceTimersByTimeAsync(2000);
  expect(rotateSpy).not.toHaveBeenCalled();
  stop();
});

test('a rejected rotateIfExpired() does not throw out of the interval callback', async () => {
  vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
    runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
  });
  const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const fakeConfig = { store: { rotateIfExpired: vi.fn().mockRejectedValue(new Error('disk error')) } } as never;
  const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
    auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-retention-does-not-exist.jsonl'), maxAgeMs: 1,
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(consoleSpy).toHaveBeenCalled();
  stop();
});
```

**Step 2 — run, verify fails:**
Run: `pnpm --filter @orbital/orchestrator exec vitest run src/scheduler.spec.ts -t "retention"`
Expected: FAIL — `startScheduler` doesn't yet accept a 4th `retention` parameter.

**Step 3 — implement** (`packages/orchestrator/src/scheduler.ts`, full replacement of the file's tick-building logic):
```typescript
import { pruneExpiredSegments } from '@orbital/core';
import { triggerRun, type RunConfig } from './run.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';

export interface SchedulerHandle { stop: () => void; }
export interface RetentionConfig { auditLogPath: string; maxAgeMs: number; }

const DEFAULT_RETENTION: RetentionConfig = {
  auditLogPath: process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
  maxAgeMs: 0, // disabled unless explicitly configured (main.ts computes the real default from ORBITAL_RETENTION_MAX_AGE_DAYS)
};

/** Isolated in its own try/catch, called before triggerRun() each tick so any rotation that
 *  fires lands before this tick's own appendVerdict() calls. Never awaited by the interval
 *  callback itself (matches triggerRun()'s existing fire-and-forget style) -- a slow retention
 *  sweep must not delay the tick's own investigation work. */
async function runRetentionSweep(config: RunConfig, retention: RetentionConfig): Promise<void> {
  if (retention.maxAgeMs <= 0) return;
  try {
    // config.store: AuditStore — rotateIfExpired is optional on that interface (P5.1), so this
    // type-checks directly with no cast needed once P5.1 lands.
    await config.store.rotateIfExpired?.(retention.maxAgeMs);
    pruneExpiredSegments(retention.auditLogPath, retention.maxAgeMs);
  } catch (err) {
    console.error('[orchestrator] retention sweep failed:', err);
  }
}

export function startScheduler(
  intervalMs: number,
  config: RunConfig,
  heartbeatPath: string = process.env.ORBITAL_HEARTBEAT_PATH ?? DEFAULT_HEARTBEAT_PATH,
  retention: RetentionConfig = DEFAULT_RETENTION,
): SchedulerHandle {
  touchHeartbeat(heartbeatPath);
  const timer = setInterval(() => {
    touchHeartbeat(heartbeatPath);
    void runRetentionSweep(config, retention);
    triggerRun(config).catch((err) => {
      console.error('[orchestrator] scheduled run failed:', err);
    });
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
```
Note: `config.store` is typed `AuditStore` (via `RunConfig`), and `rotateIfExpired` is optional on that interface as of P5.1 — `config.store.rotateIfExpired?.(retention.maxAgeMs)` type-checks directly with no cast, since `RunConfig.store: AuditStore` already exposes the optional method once P5.1 has landed (this task depends on P5.1, per the Phase Dependency Map).

**Step 4 — wire `main.ts`** (add the retention default computation and thread it through `runInitialAndSchedule`). `main.ts` already imports `optionalNumericEnv` from `./load-config.js` (verified: `import { loadPolicyArtifact, optionalNumericEnv } from './load-config.js';` already exists at the top of the real file) — do not add a second import line for it, only add the new `DAY_MS` constant:
```typescript
// add near the top of the file, alongside the existing constants/imports — do NOT duplicate
// the existing `import { loadPolicyArtifact, optionalNumericEnv } from './load-config.js';` line
const DAY_MS = 1000 * 60 * 60 * 24;

// ... inside main(), alongside the existing intervalMs computation:
  const retentionMaxAgeDays = optionalNumericEnv('ORBITAL_RETENTION_MAX_AGE_DAYS', 0);
  const retention = {
    auditLogPath: process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
    maxAgeMs: retentionMaxAgeDays * DAY_MS,
  };
  console.log(`[orchestrator] starting scheduler: namespace=${namespace} intervalMs=${intervalMs} retentionMaxAgeDays=${retentionMaxAgeDays || 'disabled'}`);
  const handle = await runInitialAndSchedule(intervalMs, runConfig, undefined, retention);
```
And update `runInitialAndSchedule`'s own signature to thread the new parameter through to `startScheduler`:
```typescript
export async function runInitialAndSchedule(
  intervalMs: number,
  runConfig: RunConfig,
  heartbeatPath: string = process.env.ORBITAL_HEARTBEAT_PATH ?? DEFAULT_HEARTBEAT_PATH,
  retention?: Parameters<typeof startScheduler>[3],
): Promise<SchedulerHandle> {
  touchHeartbeat(heartbeatPath);
  await triggerRun(runConfig).catch((err) => console.error('[orchestrator] initial run failed:', err));
  return startScheduler(intervalMs, runConfig, heartbeatPath, retention);
}
```
(`retention?: ...` stays optional with `startScheduler`'s own default applying when omitted — existing callers/tests of `runInitialAndSchedule` that don't pass a 4th arg are unaffected.)

**Step 5 — rebuild `@orbital/core` (and its own workspace dependencies) before running or typechecking anything that imports the new export:**
**Verified, not assumed:** `packages/core/package.json` resolves `main`/`types` to `./dist/index.js`/`./dist/index.d.ts`; `dist/` is `.gitignore`d (`.gitignore:2`, `dist/`) and nothing in this repo — no root `package.json` script, no prior phase step, no `.github/workflows/ci.yml` step — ever rebuilds it on the host (only the root `Dockerfile`'s own build stage does, self-contained, via `RUN pnpm --filter @orbital/orchestrator... --filter @orbital/server... --filter @orbital/ui... run build`). Confirmed empirically during this revision: with `packages/core/dist` removed, `pnpm --filter @orbital/orchestrator run typecheck` fails immediately with `error TS2307: Cannot find module '@orbital/core'` across every file that imports it. Step 3 above adds a **brand-new** `import { pruneExpiredSegments } from '@orbital/core';` to `scheduler.ts`, and `main.ts` (included in this same package's `typecheck`) already imports both `@orbital/core` and `@orbital/orbit-workloads` the same way — so both must be built, not just `@orbital/core`, before Step 6 or Step 7 below can succeed. Root `package.json` has no `"build"` script at all today (confirmed by reading it), so `pnpm -r run build` (recursive — builds every workspace package that defines a `build` script, in dependency order: `core`/`orbit-workloads` before `orchestrator`/`server`/`ui`/`evals`) is the correct, side-effect-free command — verified by running it against this exact repo during this revision (all 6 packages built cleanly in ~13s, correct dependency order, no root-script collision since none exists to collide with).
Run: `pnpm -r run build`
Expected: exit 0; `packages/core/dist/index.js` and `packages/orbit-workloads/dist/index.js` (re)created.

**Step 6 — run, verify passes:**
Run: `pnpm --filter @orbital/orchestrator exec vitest run src/scheduler.spec.ts`
Expected: PASS, all tests (existing + new) green.

**Step 7 — full orchestrator suite:**
Run: `pnpm --filter @orbital/orchestrator test && pnpm --filter @orbital/orchestrator typecheck`
Expected: both exit 0.

**Step 8 — commit:**
```bash
git add packages/orchestrator/src/scheduler.ts packages/orchestrator/src/scheduler.spec.ts packages/orchestrator/src/main.ts
git commit -m "feat(orchestrator): wire retention sweep into the scheduler tick via ORBITAL_RETENTION_MAX_AGE_DAYS"
```
Note: `packages/*/dist` is `.gitignore`d — Step 5's rebuild output is not committed here, matching every other package's existing convention in this repo (dist is always a build artifact, never checked in).

**Required checks:** Steps 5, 6, 7.
**Checkpoint type:** none (AFK).
**Exit criteria:** `pnpm --filter @orbital/orchestrator test` exits 0; `pnpm --filter @orbital/orchestrator exec vitest run src/scheduler.spec.ts -t "never touches"` confirms retention stays off by default (backward-compatible).

---

### P5.5 — Helm: `values.yaml` + `deployment.yaml` retention wiring
*(strategy: incremental)*

**Objective:** Expose `retention.maxAgeDays` as a real Helm value, wired to the orchestrator container's env.

**Files:**
- Modify: `charts/orbital/values.yaml`
- Modify: `charts/orbital/templates/deployment.yaml`

**Allowed scope:** these 2 files only.

**Step 1 — add the values field** (`charts/orbital/values.yaml`, after the `orchestrator:` block):
```yaml
orchestrator:
  scheduleIntervalMs: 60000
  maxUsdPerRun: 5
  prometheusPort: 9090
  resources:
    requests: { cpu: 100m, memory: 128Mi }
    limits: { cpu: 500m, memory: 512Mi }

retention:
  # Days after which an evidence-log entry is eligible for retention pruning. Pruning never
  # edits an entry in place (see packages/core/src/audit-log/jsonl-store.ts's
  # rotateIfExpired() doc comment) -- it rotates the live segment to a frozen archive once its
  # oldest entry crosses this threshold, then deletes whole archive segments once their newest
  # entry also crosses it. Actual deletion can lag up to ~2x this value in the worst case, an
  # accepted trade-off documented alongside rotateIfExpired(). Set to 0 to disable pruning
  # entirely (evidence log grows unbounded).
  maxAgeDays: 90

server:
```
(Insert the `retention:` block between the existing `orchestrator:` and `server:` top-level keys.)

**Step 2 — wire the env var** (`charts/orbital/templates/deployment.yaml`, orchestrator container's `env` list, immediately after the existing `ORBITAL_AUDIT_LOG_PATH` line):
```yaml
            - { name: ORBITAL_AUDIT_LOG_PATH, value: "/data/evidence.jsonl" }
            - { name: ORBITAL_RETENTION_MAX_AGE_DAYS, value: "{{ .Values.retention.maxAgeDays }}" }
            - { name: ORBITAL_POLICY_PATH, value: "/etc/orbital/policy.json" }
```

**Step 3 — verify via `helm lint` + `helm template | kubeconform`** (reusing the exact required overrides `evals/src/exit-gate-phase4.integration.spec.ts` already proves necessary for `networkpolicy.yaml`'s guards):
Run:
```bash
helm lint charts/orbital \
  --set models.local.baseUrl=http://x \
  --set models.local.networkPolicy.podSelector.app=local-model \
  --set 'models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default' \
  --set models.byo.baseUrl=http://y \
  --set models.byo.networkPolicy.podSelector.app=byo-model \
  --set 'models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default'
```
Expected: output contains `0 chart(s) failed`.
Run (same overrides, piped to kubeconform):
```bash
helm template orbital charts/orbital \
  --set models.local.baseUrl=http://x \
  --set models.local.networkPolicy.podSelector.app=local-model \
  --set 'models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default' \
  --set models.byo.baseUrl=http://y \
  --set models.byo.networkPolicy.podSelector.app=byo-model \
  --set 'models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default' \
  | kubeconform -strict -summary
```
Expected: exit 0, summary reports 0 errors.
Run (confirm the new env var actually renders with the real default, no override needed):
```bash
helm template orbital charts/orbital \
  --set models.local.baseUrl=http://x --set models.local.networkPolicy.podSelector.app=local-model \
  --set 'models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default' \
  --set models.byo.baseUrl=http://y --set models.byo.networkPolicy.podSelector.app=byo-model \
  --set 'models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default' \
  | grep -A1 ORBITAL_RETENTION_MAX_AGE_DAYS
```
Expected: shows `value: "90"`.

**Step 4 — commit:**
```bash
git add charts/orbital/values.yaml charts/orbital/templates/deployment.yaml
git commit -m "feat(chart): expose retention.maxAgeDays, wire ORBITAL_RETENTION_MAX_AGE_DAYS into the orchestrator env"
```

**Required checks:** Step 3 (all 3 commands).
**Checkpoint type:** none (AFK).
**Exit criteria:** `helm lint` reports 0 failures; `helm template | kubeconform` exits 0; the rendered env var shows the real default value.

---

### P5.6 — `README.md`
*(strategy: mvp_first)*

**Objective:** A skimmable root README covering overview, architecture, prerequisites, and a quickstart pointing at `scripts/demo.sh`.

**Files:**
- Create: `README.md`

**Step 1 — write the file:**
```markdown
# Orbital

Read-only AI agents in orbits around one Kubernetes cluster, an orchestrator that correlates
their findings, and explained **verdicts** — what happened, timeline, evidence, what was
checked and ruled out, a recommendation, and blast radius — instead of raw alerts. Triage runs
on a local model; a BYO large model writes the final verdict. Ships as a single Helm install.

Full product story: [`docs/foundation-v0.1.md`](docs/foundation-v0.1.md).

## Architecture

- **Orbits** (`packages/orbit-workloads` today; Network/Identity/Posture planned for v1.1) —
  read-only, RBAC-scoped investigations against one plane of the cluster.
- **Orchestrator** (`packages/orchestrator`) — schedules orbit runs, correlates findings,
  writes verdicts to a hash-chained, append-only evidence log, delivers to Slack/webhook.
- **Server** (`packages/server`) — read-only HTTP + SSE API over the evidence log, serves the UI.
- **UI** (`packages/ui`) — React + Vite control room: an orbital view and per-verdict detail.
- **Chart** (`charts/orbital`) — one Helm install: RBAC (read-only, `get`/`list`/`watch` only),
  NetworkPolicy, orchestrator+server Deployment, evidence-log volume.

Every tool call an agent makes goes through a `TrustedToolRegistry`; every verdict is appended
to a hash-chained evidence log before it's delivered anywhere; text the agents read from the
cluster (labels, logs, events) is treated as data, never instructions.

## Prerequisites

- [Docker](https://www.docker.com/) (running)
- [`kind`](https://kind.sigs.k8s.io/)
- [`helm`](https://helm.sh/) (v3)
- [`kubectl`](https://kubernetes.io/docs/tasks/tools/)
- Node 22+
- [`pnpm`](https://pnpm.io/) 10+

## Quickstart

```bash
git clone https://github.com/david-delacruz/orbital.git
cd orbital
./scripts/demo.sh
```

This builds the two Docker images, stands up a local `kind` cluster named `orbital-demo`,
installs Orbital via Helm, plants 3 sample incidents, waits for verdicts, and opens the control
room UI in your browser — typically well under 10 minutes on a machine with Docker already
running. Set `ORBITAL_DEMO_KEEP_CLUSTER=1` to skip automatic teardown afterward.

For the manual, step-by-step path `scripts/demo.sh` automates (useful for a real, non-demo
install, or if you want to see each step individually), see
[`docs/install-guide.md`](docs/install-guide.md).

## Development

```bash
pnpm install
pnpm -r run build   # workspace packages resolve each other via package.json main/types
                     # (dist/), which is gitignored -- build once before typecheck/test
pnpm typecheck && pnpm lint && pnpm test
```

See `CLAUDE.md` for the full engineering hard-rules list (dependency discipline, read-only
agents, evidence-log invariants) and `plan_v1.md` for the phased v1 build plan.
```

**Step 2 — verify:**
Run: `test -f README.md && grep -c "^## " README.md`
Expected: file exists, at least 5 `##` sections.
Run (confirm the build step is actually present, not just described in this plan): `grep -q "pnpm -r run build" README.md && echo "build step present"`
Expected: prints `build step present`.

**Step 3 — commit:**
```bash
git add README.md
git commit -m "docs: add root README — overview, architecture, prerequisites, quickstart"
```

**Required checks:** Step 2.
**Checkpoint type:** none (AFK).
**Exit criteria:** `README.md` exists at repo root with a working quickstart pointing at `scripts/demo.sh` (path confirmed to exist after P5.8).

---

### P5.7 — `docs/install-guide.md`
*(strategy: mvp_first)*

**Objective:** The manual step-by-step path, extracted from `evals/scripts/phase4-exit-gate.sh`'s proven command sequence (demo-flavored, not test-flavored).

**Traced, not assumed — no `pnpm -r run build` step needed in this file:** unlike `README.md`'s "Development" section (P5.6, which runs `pnpm typecheck`/`pnpm test` on the host and does need the build step, see P5.4 Step 5's rationale), every command in this file's manual path either builds inside Docker (`docker build`, whose `Dockerfile` build stage already runs `pnpm ... run build` self-contained) or operates purely against `kind`/`kubectl`/`helm` — it never runs a bare host `pnpm typecheck`/`pnpm test`/`pnpm build`. A design partner following this file manually therefore never hits the missing-`dist/` gap.

**Files:**
- Create: `docs/install-guide.md`

**Step 1 — write the file** (every command below is the same proven shape `evals/scripts/phase4-exit-gate.sh` already uses, renamed for a demo/manual-install context):
```markdown
# Install Guide (manual path)

This is the step-by-step path [`scripts/demo.sh`](../scripts/demo.sh) automates. Use it if you
want to run each step yourself, or to install Orbital against a real (non-`kind`) cluster.

## 1. Build the images

```bash
docker build -t orbital-orchestrator-server:0.1.0 -f Dockerfile .
docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile .   # local model stand-ins for this demo
```

## 2. Create a cluster (skip if installing against a real cluster)

```bash
kind create cluster --name orbital-demo
kind load docker-image orbital-orchestrator-server:0.1.0 --name orbital-demo
kind load docker-image orbital-evals-stub:0.1.0 --name orbital-demo
```

## 3. Plant sample incidents (skip against a real cluster with real workloads)

```bash
kubectl --context kind-orbital-demo apply -f evals/src/fixtures/namespace.yaml
kubectl --context kind-orbital-demo apply \
  -f evals/src/incidents/model-stubs.yaml \
  -f evals/src/incidents/cluster-admin-sa.yaml \
  -f evals/src/incidents/privileged-pod-appeared.yaml \
  -f evals/src/incidents/unusual-egress.yaml
kubectl --context kind-orbital-demo wait --for=condition=Available deployment/local-triage-stub -n orbital-evals --timeout=90s
kubectl --context kind-orbital-demo wait --for=condition=Available deployment/byo-verdict-stub -n orbital-evals --timeout=90s
```

## 4. Install via Helm

```bash
kubectl --context kind-orbital-demo create namespace orbital --dry-run=client -o yaml | kubectl --context kind-orbital-demo apply -f -
cat > /tmp/orbital-values.yaml <<'EOF'
namespace:
  watch: orbital-evals
models:
  local:
    baseUrl: http://local-triage-stub.orbital-evals.svc.cluster.local
    networkPolicy:
      podSelector: { app: local-triage-stub }
      namespaceSelector: { kubernetes.io/metadata.name: orbital-evals }
  byo:
    baseUrl: http://byo-verdict-stub.orbital-evals.svc.cluster.local
    networkPolicy:
      podSelector: { app: byo-verdict-stub }
      namespaceSelector: { kubernetes.io/metadata.name: orbital-evals }
EOF
helm --kube-context kind-orbital-demo upgrade --install orbital charts/orbital -n orbital -f /tmp/orbital-values.yaml
kubectl --context kind-orbital-demo wait --for=condition=Available deployment/orchestrator -n orbital --timeout=180s
```

For a real cluster, replace the `models.*.baseUrl`/`networkPolicy` values with your actual
local-triage and BYO-verdict model endpoints, and set `namespace.watch` to the namespace you
want Orbital to observe. See `charts/orbital/values.yaml` for every available field, including
`retention.maxAgeDays` (verdict evidence-log retention, default 90 days, `0` disables pruning).

## 5. Open the UI

```bash
kubectl --context kind-orbital-demo port-forward -n orbital svc/orbital-server 18080:80
```

Then open `http://localhost:18080`. `GET /api/verdicts` lists verdicts directly if you'd rather
check via `curl`.

## 6. Tear down

```bash
kind delete cluster --name orbital-demo
```

Never run a bare `kind delete cluster` (no `--name`) or a bare `kubectl`/`helm` command without
an explicit `--context`/`-n` — on a machine with other `kind` clusters present, an unscoped
command can target the wrong one.
```

**Step 2 — verify:**
Run: `test -f docs/install-guide.md && grep -c "^## " docs/install-guide.md`
Expected: file exists, 6 `##` sections.

**Step 3 — commit:**
```bash
git add docs/install-guide.md
git commit -m "docs: add manual install guide (the path scripts/demo.sh automates)"
```

**Required checks:** Step 2.
**Checkpoint type:** none (AFK).
**Exit criteria:** file exists with all 6 numbered sections; every command in it uses an explicit `--context`/`--kube-context`/`-n`/`--name`.

---

### P5.8 — `scripts/demo.sh`
*(strategy: mvp_first — single script, built once as a whole since its steps are inherently sequential)*

**Objective:** One command, clone-to-live-UI, reusing the proven `phase4-exit-gate.sh` sequence, colorized `pulse`-style output, explicit cluster-name scoping on every command, automated teardown with an opt-out.

**Files:**
- Create: `scripts/demo.sh` (executable)

**Step 1 — write the file:**
```bash
#!/usr/bin/env bash
# =============================================================================
# scripts/demo.sh — One-command Orbital demo: kind cluster + 3 planted
#                    incidents + live control-room UI.
#
# Usage: ./scripts/demo.sh
# Env:   ORBITAL_DEMO_KEEP_CLUSTER=1   skip automatic teardown on exit
#
# Safety: every kind/kubectl/helm command below carries an explicit
# --name/--context/--kube-context/-n. This script never relies on a bare
# command defaulting to "whatever cluster is currently selected" — on a
# machine with other kind clusters present (e.g. a pre-existing
# "thaamiru-sandbox"), an unscoped command could otherwise target the wrong
# one. This script only ever touches its own "orbital-demo" cluster.
# =============================================================================
set -euo pipefail

CLUSTER_NAME="orbital-demo"
KUBECTX="kind-${CLUSTER_NAME}"
NAMESPACE="orbital"
EVAL_NAMESPACE="orbital-evals"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
cd "$REPO_ROOT"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; BOLD='\033[1m'; RESET='\033[0m'
step() { echo -e "\n${BLUE}▶ ${BOLD}$1${RESET}"; }
ok()   { echo -e "  ${GREEN}✓${RESET} $1"; }
warn() { echo -e "  ${YELLOW}⚠${RESET}  $1"; }
die()  { echo -e "\n${RED}✗ $1${RESET}\n" >&2; exit 1; }

START_TS=$(date +%s)
PF_PID=""

cleanup() {
  if [[ -n "$PF_PID" ]]; then kill "$PF_PID" 2>/dev/null || true; fi
  if [[ "${ORBITAL_DEMO_KEEP_CLUSTER:-0}" == "1" ]]; then
    warn "ORBITAL_DEMO_KEEP_CLUSTER=1 set — leaving cluster '${CLUSTER_NAME}' running."
    warn "Tear down later with: kind delete cluster --name ${CLUSTER_NAME}"
    return
  fi
  step "Tearing down demo cluster"
  kind delete cluster --name "${CLUSTER_NAME}" >/dev/null 2>&1 || true
  ok "Deleted kind cluster '${CLUSTER_NAME}'"
}
trap cleanup EXIT

# --- Step 1: prerequisites --------------------------------------------------
step "Checking prerequisites"
for bin in docker kind helm kubectl node pnpm; do
  command -v "$bin" >/dev/null 2>&1 || die "'$bin' not found on PATH. See README.md prerequisites."
done
docker info >/dev/null 2>&1 || die "Docker is not running. Start Docker Desktop (or your daemon) and retry."
ok "docker, kind, helm, kubectl, node, pnpm present; Docker daemon is running"

# --- Step 2: build images ----------------------------------------------------
step "Building Docker images (this can take a few minutes on a cold cache)"
docker build -t orbital-orchestrator-server:0.1.0 -f Dockerfile . \
  || die "Failed to build orbital-orchestrator-server:0.1.0 — see build output above."
docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile . \
  || die "Failed to build orbital-evals-stub:0.1.0 — see build output above."
ok "Images built"

# --- Step 3: create the demo cluster ----------------------------------------
step "Creating kind cluster '${CLUSTER_NAME}'"
if kind get clusters 2>/dev/null | grep -qx "${CLUSTER_NAME}"; then
  warn "Cluster '${CLUSTER_NAME}' already exists — reusing it."
else
  kind create cluster --name "${CLUSTER_NAME}" || die "kind create cluster --name ${CLUSTER_NAME} failed."
fi
ok "Cluster '${CLUSTER_NAME}' ready"

step "Loading images into '${CLUSTER_NAME}'"
kind load docker-image orbital-orchestrator-server:0.1.0 --name "${CLUSTER_NAME}" \
  || die "kind load docker-image failed for orbital-orchestrator-server."
kind load docker-image orbital-evals-stub:0.1.0 --name "${CLUSTER_NAME}" \
  || die "kind load docker-image failed for orbital-evals-stub."
ok "Images loaded"

# --- Step 4: plant model stubs + 3 sample incidents -------------------------
step "Planting model stubs and 3 sample incidents"
kubectl --context "${KUBECTX}" apply -f evals/src/fixtures/namespace.yaml
kubectl --context "${KUBECTX}" apply \
  -f evals/src/incidents/model-stubs.yaml \
  -f evals/src/incidents/cluster-admin-sa.yaml \
  -f evals/src/incidents/privileged-pod-appeared.yaml \
  -f evals/src/incidents/unusual-egress.yaml
kubectl --context "${KUBECTX}" wait --for=condition=Available deployment/local-triage-stub -n "${EVAL_NAMESPACE}" --timeout=90s || {
  echo "  local-triage-stub logs:"; kubectl --context "${KUBECTX}" logs -n "${EVAL_NAMESPACE}" -l app=local-triage-stub --tail=30 2>&1 | sed 's/^/    /'
  die "local-triage-stub never became Available."
}
kubectl --context "${KUBECTX}" wait --for=condition=Available deployment/byo-verdict-stub -n "${EVAL_NAMESPACE}" --timeout=90s || {
  echo "  byo-verdict-stub logs:"; kubectl --context "${KUBECTX}" logs -n "${EVAL_NAMESPACE}" -l app=byo-verdict-stub --tail=30 2>&1 | sed 's/^/    /'
  die "byo-verdict-stub never became Available."
}
ok "Model stubs healthy, 3 incidents planted in '${EVAL_NAMESPACE}'"

# --- Step 5: Helm install ----------------------------------------------------
step "Installing Orbital via Helm"
kubectl --context "${KUBECTX}" create namespace "${NAMESPACE}" --dry-run=client -o yaml | kubectl --context "${KUBECTX}" apply -f -
cat > /tmp/orbital-demo-values.yaml <<EOF
namespace:
  watch: ${EVAL_NAMESPACE}
models:
  local:
    baseUrl: http://local-triage-stub.${EVAL_NAMESPACE}.svc.cluster.local
    networkPolicy:
      podSelector: { app: local-triage-stub }
      namespaceSelector: { kubernetes.io/metadata.name: ${EVAL_NAMESPACE} }
  byo:
    baseUrl: http://byo-verdict-stub.${EVAL_NAMESPACE}.svc.cluster.local
    networkPolicy:
      podSelector: { app: byo-verdict-stub }
      namespaceSelector: { kubernetes.io/metadata.name: ${EVAL_NAMESPACE} }
EOF
helm --kube-context "${KUBECTX}" upgrade --install orbital charts/orbital -n "${NAMESPACE}" -f /tmp/orbital-demo-values.yaml \
  || die "helm install failed. Inspect with: kubectl --context ${KUBECTX} describe pods -n ${NAMESPACE}"
ok "Helm release 'orbital' installed in namespace '${NAMESPACE}'"

step "Waiting for the orchestrator to become Ready"
kubectl --context "${KUBECTX}" wait --for=condition=Available deployment/orchestrator -n "${NAMESPACE}" --timeout=180s || {
  echo "  orchestrator logs:"; kubectl --context "${KUBECTX}" logs -n "${NAMESPACE}" deploy/orchestrator -c orchestrator --tail=50 2>&1 | sed 's/^/    /'
  die "orchestrator deployment never became Available."
}
ok "orchestrator is Ready"

# --- Step 6: wait for 3 verdicts ---------------------------------------------
step "Waiting for 3 verdicts"
kubectl --context "${KUBECTX}" port-forward -n "${NAMESPACE}" svc/orbital-server 18080:80 >/tmp/orbital-demo-pf.log 2>&1 &
PF_PID=$!
sleep 2

VERDICT_DEADLINE=$(( $(date +%s) + 90 ))
VERDICT_COUNT=0
while [[ $(date +%s) -lt ${VERDICT_DEADLINE} ]]; do
  VERDICT_COUNT=$(curl -sf http://localhost:18080/api/verdicts 2>/dev/null \
    | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{try{console.log(JSON.parse(d).length)}catch{console.log(0)}})' \
    2>/dev/null || echo 0)
  [[ "${VERDICT_COUNT}" -ge 3 ]] && break
  sleep 3
done
if [[ "${VERDICT_COUNT}" -lt 3 ]]; then
  echo "  orchestrator logs:"; kubectl --context "${KUBECTX}" logs -n "${NAMESPACE}" deploy/orchestrator -c orchestrator --tail=50 2>&1 | sed 's/^/    /'
  die "Timed out waiting for 3 verdicts (saw ${VERDICT_COUNT})."
fi
ok "${VERDICT_COUNT} verdicts found"

# --- Step 7: open the UI ------------------------------------------------------
step "Opening the control room UI"
DASHBOARD_URL="http://localhost:18080"
if command -v open >/dev/null 2>&1; then open "${DASHBOARD_URL}"
elif command -v xdg-open >/dev/null 2>&1; then xdg-open "${DASHBOARD_URL}" &
else warn "Open ${DASHBOARD_URL} manually in your browser."
fi
ok "Dashboard: ${DASHBOARD_URL}"

# --- Step 8: summary ----------------------------------------------------------
END_TS=$(date +%s)
ELAPSED=$(( END_TS - START_TS ))
echo ""
echo -e "${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo -e "${BOLD}  Orbital demo ready${RESET}"
echo -e "${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo -e "  Dashboard : ${BOLD}${DASHBOARD_URL}${RESET}"
echo -e "  Verdicts  : ${VERDICT_COUNT}"
echo -e "  Elapsed   : ${ELAPSED}s ($(( ELAPSED / 60 ))m $(( ELAPSED % 60 ))s)"
if [[ ${ELAPSED} -le 600 ]]; then
  echo -e "  ${GREEN}${BOLD}✓ Under the 10-minute accept-line budget.${RESET}"
else
  echo -e "  ${YELLOW}${BOLD}⚠ Over the 10-minute budget — see docs/install-guide.md for the manual path.${RESET}"
fi
echo ""
echo -e "  Press Ctrl+C to tear this demo down (or it tears down automatically on exit)."
echo -e "  Set ORBITAL_DEMO_KEEP_CLUSTER=1 beforehand to keep the cluster running instead."
echo ""

wait "${PF_PID}" 2>/dev/null || true
```

**Step 2 — make it executable and lint it:**
Run: `chmod +x scripts/demo.sh && bash -n scripts/demo.sh`
Expected: `bash -n` (syntax check) exits 0 with no output.
Run (if `shellcheck` is available; skip gracefully otherwise): `command -v shellcheck >/dev/null 2>&1 && shellcheck scripts/demo.sh || echo "shellcheck not installed, skipping"`
Expected: 0 errors, or the skip message.

**Step 3 — commit:**
```bash
git add scripts/demo.sh
git commit -m "feat: scripts/demo.sh — one-command kind + Helm + planted-incidents demo"
```

**Required checks:** Step 2.
**Checkpoint type:** none (AFK) — the script exists and is syntactically valid; the LIVE, timed run is P5.9's own dedicated, gated step.
**Exit criteria:** `scripts/demo.sh` exists, is executable, passes `bash -n`; every `kind`/`kubectl`/`helm` invocation in it carries an explicit `--name`/`--context`/`--kube-context`/`-n`.

---

### P5.9 — Live, timed accept-line proof
*(strategy: mvp_first — this phase's sole purpose is the literal accept line)*

**Objective:** Run `scripts/demo.sh` for real, on a fresh `kind` cluster, with a real stopwatch, and prove `thaamiru-sandbox` was never touched. This is `plan_v1.md`'s literal Phase 5 accept line.

**Files:** none modified — verification only, plus `progress.md`/`activeContext.md` memory updates (router-owned, not this task).

**Step 1 — record pre-run cluster state (baseline for the safety check):**
Run:
```bash
kind get clusters 2>&1 | tee /tmp/orbital-kind-clusters-before.txt
kubectl config get-contexts 2>&1 | tee /tmp/orbital-kubectx-before.txt
```
Expected: if `thaamiru-sandbox` exists on this machine, it appears in `/tmp/orbital-kind-clusters-before.txt`; note its exact current state (running, any workloads) is NOT this script's concern — only that it's untouched afterward.

**Step 2 — full workspace verification first (no regressions from P5.0-P5.5):**
Run: `pnpm install && pnpm -r run build && pnpm typecheck && pnpm lint && pnpm test && pnpm audit --audit-level=high`
**Why `pnpm -r run build` is here:** `packages/core`, `packages/orbit-workloads`, `packages/orchestrator`, and `packages/server` all resolve their inter-package imports (`@orbital/core`, `@orbital/orbit-workloads`) via each package's own `package.json` `main`/`types` field, which points at `./dist/...` — a `.gitignore`d, host-build-only artifact (see P5.4 Step 5's own verified rationale). On a genuinely fresh `git clone` this directory is instructed to run against, `dist/` does not exist yet for any package, so a bare `pnpm typecheck`/`pnpm test` (with no prior build) fails immediately with `Cannot find module '@orbital/core'` — confirmed empirically during this plan revision. `pnpm -r run build` (recursive, dependency-order-respecting, verified to complete in ~13s with no side effects against this exact repo) must run once, right after `pnpm install`, before any typecheck/lint/test step in this fresh-clone sequence.
Expected: all exit 0 (install, build, typecheck, lint, full test suite green, no high/critical `pnpm audit` findings — 2 pre-existing lows are an accepted, unchanged baseline per prior phases).

**Step 3 — run the real, timed demo:**
Run: `time ./scripts/demo.sh`
Expected: script completes, opens a browser to `http://localhost:18080` showing ≥3 verdicts, prints its own `Elapsed` summary line, and `time`'s own real/user/sys output is captured as independent, external corroboration of the script's self-reported elapsed time (two measurements of the same run, cross-checked against each other).
Then, when ready to end the demo session: press Ctrl+C in the terminal running `scripts/demo.sh` to trigger its own `cleanup()` trap (automatic teardown, unless `ORBITAL_DEMO_KEEP_CLUSTER=1` was set).

**Step 4 — record the actual measured time, gate on the accept line:**
- If elapsed ≤ 600 seconds (10 minutes): accept line **met**. Record the exact `real` time from `time`'s output plus `scripts/demo.sh`'s own printed `Elapsed` line in `progress.md`.
- If elapsed > 600 seconds: per `plan_v1.md`'s own phase-stop rule ("if an accept line cannot be met, the phase stops and the reason goes in `docs/decisions/`"), this phase does **not** close silently. Stop, report the real measured time and which step consumed the most wall-clock (almost certainly the cold-cache `docker build` in Step 2 of `scripts/demo.sh` — re-run once more to measure a warm-cache time separately, since a design partner's SECOND run, or a run with Docker's build cache already warm, is the realistic steady-state number), and surface this to the user as a blocking finding requiring a decision (e.g., document a "first run may exceed 10 minutes on a cold Docker cache" caveat in the README and treat the accept line as satisfied for a warm-cache run, or invest in further build-time optimization) — do not silently narrow the accept line.

**Step 5 — verify `thaamiru-sandbox` (and every other pre-existing cluster) was never touched:**
Run:
```bash
kind get clusters 2>&1 | tee /tmp/orbital-kind-clusters-after.txt
diff /tmp/orbital-kind-clusters-before.txt /tmp/orbital-kind-clusters-after.txt
kubectl config get-contexts 2>&1 | tee /tmp/orbital-kubectx-after.txt
diff /tmp/orbital-kubectx-before.txt /tmp/orbital-kubectx-after.txt
```
Expected: the only permitted diff between before/after is the `orbital-demo` cluster/context itself appearing (if `ORBITAL_DEMO_KEEP_CLUSTER=1` was used) or being absent again (default auto-teardown) — every other line, including any `thaamiru-sandbox` entry, is byte-identical before and after.
If `thaamiru-sandbox` exists on this machine, additionally run: `kubectl --context kind-thaamiru-sandbox get pods -A 2>&1 | tee /tmp/orbital-thaamiru-after.txt` and confirm (by inspection, or by comparing against a pre-run capture if one is available) nothing in it changed as a side effect of this run.

**Step 6 — update `progress.md` (memory, router-owned persistence — this task only supplies the evidence, does not write memory files directly):**
Record: the full P5.0-P5.9 command list and results, the real measured `scripts/demo.sh` elapsed time (both cold and warm-cache if Step 4's contingency fired), the `thaamiru-sandbox` untouched confirmation, and the final `pnpm test` count.

**Required checks:** Steps 2, 3, 5 (all commands above).
**Checkpoint type:** none (AFK) for running the commands; **human_verify** for Step 4's contingency path only (if the 10-minute budget is missed, this becomes a user-facing decision, not a silent pass).
**Exit criteria:** `pnpm typecheck && pnpm lint && pnpm test && pnpm audit --audit-level=high` all exit 0; `scripts/demo.sh` completes with ≥3 verdicts visible in the opened browser tab; measured elapsed time ≤ 600s (or the Step 4 contingency is explicitly resolved with the user, not silently accepted); `thaamiru-sandbox`/all other pre-existing clusters and contexts are byte-identical before and after.

---

## Phase Autonomy Classification

| Phase | Checkpoint Type | Classification | Reason |
|---|---|---|---|
| P5.0 | none | AFK | Single doc artifact, pre-approved content by the design doc. |
| P5.1 | none | AFK | Pure TS, fully unit-testable, no external systems. |
| P5.2 | none | AFK | Pure TS, fully unit-testable, no external systems. |
| P5.3 | none | AFK | Pure TS, fully unit-testable, no external systems. |
| P5.4 | none | AFK | Pure TS + fake-timer tests, no external systems. |
| P5.5 | none | AFK | `helm lint`/`kubeconform` are deterministic, scriptable checks. |
| P5.6 | none | AFK | Static doc content. |
| P5.7 | none | AFK | Static doc content. |
| P5.8 | none | AFK | Script authored + syntax-checked; no live cluster touched yet. |
| P5.9 | none (human_verify only if the 10-min budget is missed) | AFK, with a narrow HITL escape hatch | The agent has Bash/Docker/`kind` access and can run the live proof directly (matching Phases 2-4's own precedent of agents running real `kind`-cluster exit gates unattended); a HITL checkpoint fires ONLY if the accept line's own numeric threshold is not met, since `plan_v1.md`'s phase-stop rule requires a human decision at that specific point, not before. |

## Acceptance Checks
- `pnpm --filter @orbital/core test` — exit 0, includes all P5.1/P5.2 retention tests.
- `pnpm --filter @orbital/server test` — exit 0, includes the P5.3 self-heal test (re-run 3x, no flakes).
- `pnpm --filter @orbital/orchestrator test` — exit 0, includes all P5.4 scheduler-retention tests.
- `helm lint charts/orbital <required overrides>` — `0 chart(s) failed`.
- `helm template orbital charts/orbital <required overrides> | kubeconform -strict -summary` — exit 0.
- `pnpm typecheck && pnpm lint && pnpm test && pnpm audit --audit-level=high` (full workspace) — all exit 0.
- `time ./scripts/demo.sh` — real, measured elapsed time ≤ 600s, ≥3 verdicts visible in the opened UI.
- `diff` of `kind get clusters`/`kubectl config get-contexts` before vs. after the full P5.9 run — no unexpected changes, `thaamiru-sandbox` (if present) byte-identical.

## Risks And Mitigations

| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| Cold Docker build cache pushes the real `scripts/demo.sh` run over the 10-minute accept-line budget on a genuinely fresh machine. | 3 | 4 | 12 | P5.9 Step 4's explicit contingency: measure both cold and warm-cache runs, surface a real miss to the user rather than silently redefining the accept line; README already sets expectations ("~2 min" style caveat can be added if the cold-cache number is high). |
| The mutex-serialization fix for `rotateIfExpired()` has a subtle bug that lets a rotation interleave with an in-flight `append()` under real concurrent load (not just the `Promise.all` unit test). | 2 | 5 | 10 | P5.1 Step 1's 5th test exercises exactly this interleaving; `verifyChain()` on the live file after the race is the pass/fail oracle, not just "did it throw." |
| `VerdictStoreService`'s switch from ranged to unranged `read()` changes performance characteristics on a very large, long-lived (non-rotating, e.g. `maxAgeDays:0`) evidence log. | 2 | 2 | 4 | Documented in P5.3's code comment as a deliberate, already-existing-cost trade-off (the ranged read already read+parsed the whole file every tick); if this ever matters in practice, retention being enabled (bounding file size) is the actual fix, not reverting this change. |
| `scripts/demo.sh`'s `node -e` inline JSON-count parsing is fragile if `curl`'s output isn't valid JSON (e.g. a 502 from a still-starting pod). | 2 | 2 | 4 | The inline script already wraps `JSON.parse` in `try/catch`, falling back to `0` (treated as "not found yet, keep polling") — matches `exit-gate-phase4.integration.spec.ts`'s own `pollVerdicts()` tolerance pattern. |
| A developer runs `scripts/demo.sh` while `evals/scripts/phase4-exit-gate.sh`'s own `orbital` test cluster is still up. | 1 | 3 | 3 | Deliberately different cluster names (`orbital-demo` vs `orbital`) — P5.8's own Durable Decision — so neither script's teardown can affect the other's cluster. |

## Summary
- Plan saved: `docs/plans/2026-09-10-produce-plan-phase-5-only-harden-plan.md`
- Phases: 10 (P5.0-P5.9)
- Risks: 5 identified (none scoring > 12; highest is the cold-cache demo-time risk, actively mitigated via an explicit contingency rather than assumed away)
- Key decisions: chain-segment rotation (never in-place hash rewrite) for retention; rotation lives only in `packages/orchestrator` (single writer) via a mutex-serialized `JsonlAuditStore` method; `VerdictStoreService` gets a rotation self-heal fix; `scripts/demo.sh` (not root `demo.sh`) reusing `evals/scripts/phase4-exit-gate.sh`'s proven command sequence; `docs/install-guide.md` kept separate from `README.md`; demo cluster named `orbital-demo` (distinct from the exit gate's `orbital`); `pnpm -r run build` added as an explicit, empirically-verified host-build prerequisite (P5.4 Step 5, P5.9 Step 2, `README.md`'s Development section) since no workspace package's `dist/` was ever rebuilt on the host anywhere else in this repo.

### Recommended Skills for BUILD (SKILL_HINTS for Router)
- None beyond craftflow's own internal skills — this phase is TypeScript/Helm/bash work already covered by this project's established conventions; no React/MongoDB/other complementary-skill triggers apply (P5.6/P5.7 are plain Markdown, not UI work).

### Confidence Score: 90/100
- +25 — every file path, real API name (`JsonlAuditStore`, `AuditStore`, `RunConfig`, `VerdictStoreService`, `scheduler.ts`'s exact signatures), and Helm value/env-var name in this plan was verified against the real, current repo (not `plan_v1.md`'s prose).
- +20 — edge cases for retention (empty file, all-expired, corrupt segment, disabled via `maxAgeMs<=0`, concurrent rotation-vs-append) are enumerated and covered by named unit tests.
- +20 — every verification command is copy-pasteable and specific (`pnpm --filter @orbital/core exec vitest run ...`, exact `helm lint`/`kubeconform` invocations reused verbatim from the proven exit-gate spec).
- +15 — the two real, non-obvious cross-cutting risks this plan discovered during research (the rotation-vs-append race, and `VerdictStoreService`'s stale-cursor freeze) are both designed around with concrete, tested mechanisms, not hand-waved.
- +2 — pass-1 fresh review caught and fixed a real global-state leak in `scripts/demo.sh` (a purposeless bare `kubectl config use-context` that threatened P5.9's own terminal-safety check) and a test-comment/test-code mismatch in P5.3, both verified against `packages/orchestrator/src/main.ts`'s real single-instance `JsonlAuditStore` lifetime rather than left for BUILD to discover.
- +4 — pass-2 (this bounded fix cycle) found and closed a real, empirically-confirmed host-build gap (no step anywhere ever ran `pnpm build` for `@orbital/core`, which P5.4's new `pruneExpiredSegments` export requires) — fixed with a verified `pnpm -r run build` step in P5.4, P5.9 Step 2, and `README.md`'s Development section, plus a traced (not assumed) confirmation that `docs/install-guide.md` needed no equivalent change — and closed the second bare `kubectl config use-context` instance pass 1 missed (in `docs/install-guide.md`, not just `scripts/demo.sh`).
- −16 — the 10-minute accept line's actual pass/fail depends on real hardware/network conditions (Docker build time, image pull for `node:22-alpine` base layers) that cannot be verified from a plan document alone; P5.9's explicit contingency path is the honest mitigation, but it is a real, not-fully-eliminable risk to one-pass success.

**Key Assumptions**:
- `retention.maxAgeDays: 90`'s specific default value is a low-impact, easily-revisited Recommended Default, not a blocking Open Decision (the accept line doesn't test any specific retention value).
- Running the retention sweep unconditionally on every scheduler tick (rather than throttled) is acceptable given the underlying `fs` operations are cheap and already idempotent — inferred from the codebase's own established tolerance for per-tick `fs` work (`touchHeartbeat()` already does this).

### Findings
- `evals/scripts/phase4-exit-gate.sh` + `evals/src/exit-gate-phase4.integration.spec.ts` together are, in effect, an already-proven "demo script" for everything except the README/UI-opening/stopwatch parts — this plan's `scripts/demo.sh` is deliberately a close derivative of that proven sequence rather than a fresh design, which is the single biggest confidence-raising fact behind this plan's technical approach.
- Two genuine, non-obvious defects were found and designed around during planning (not left for BUILD to discover): the rotation-vs-append race, and `VerdictStoreService`'s stale-`lastSeq` freeze after a rotation. Both now have named tests in P5.1 and P5.3 respectively.

### Task Status
- Follow-up tasks created: None (all identified work is captured in P5.0-P5.9 above).
- **CRITICAL:** Now execute the `TaskUpdate` tool to mark the task as completed.
