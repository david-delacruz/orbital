# Network Orbit Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task using TDD.
> **Design:** `docs/plans/2026-09-10-network-orbit-design.md` (approved, user-reviewed —
> K8s-native-only data source, the 2-investigation set, and standalone-package-vs-folded-into-
> orbit-workloads are ALL settled by that doc; do not re-litigate them here).
> **`OPEN-1` RESOLVED (user decision, 2026-09-10):** Option C — same pod/process, same
> `ServiceAccount`, extended Role. This plan was already written entirely against Option C, so no
> rework was needed. See "Open Decisions" for the full option comparison that was presented.

**Goal:** Ship `packages/orbit-network`, Orbital's second orbit — two K8s-native investigations
(unrestricted/overly-broad egress `NetworkPolicy` posture, externally-exposed `Service`) — wired
into the existing orchestrator, Helm chart, and control-room UI, proven against a real `kind`
cluster with 2 new planted incidents, following the exact "same accept template as Phase 2"
instruction in `plan_v1.md` line 68.

**Architecture:** A new standalone package mirrors `packages/orbit-workloads`'s shape byte-for-
byte (own `TrustedToolRegistry`, own investigations, own `schedule.ts`/`run-investigation.ts`),
per the design doc's settled decision. Per `OPEN-1`'s recommended resolution, it runs **in the
same `orchestrator` container/process** as `orbit-workloads` (a second `runInitialAndSchedule()`
call inside `packages/orchestrator/src/main.ts`, entirely additive to Phase 3's fan-out — `run.ts`
and `scheduler.ts` are not modified), sharing the one evidence-log `emptyDir` and the one
`orbit-workloads`-named `ServiceAccount`/Role (extended with 2 new read-only resource rules).

**Tech Stack:** TypeScript, Node 22, pnpm workspaces, vitest, tsup, zod, `@kubernetes/client-node`
(already pinned `^2.0.0`, no new dependency), `@orbital/core` (`ToolRegistry`,
`TrustedToolRegistry`, `containsWriteVerb`, `appendVerdict`, `createModelRouter`, `OrbitSchema`
already includes `'Network'` — no schema change needed there).

**Prerequisites:** Phases 0-5 complete and merged (`packages/core`, `packages/orbit-workloads`,
`packages/orchestrator`, `packages/server`, `packages/ui`, `charts/orbital` all exist and pass
their own exit gates — confirmed by direct inspection, see Codebase Reality Check). `kind`, `helm`,
`kubeconform`, `docker`, `kubectl` on PATH (same as Phase 2-4's own exit gates).

**Durable Decisions:**
1. Investigation kinds (fixed literals, matching the design doc's named files exactly):
   `'unrestricted-egress-networkpolicy'`, `'externally-exposed-service'`.
2. Tool names (fixed, RBAC-scoped 1:1 to K8s resources): `list_network_policies` (
   `NetworkingV1Api.listNamespacedNetworkPolicy`), `list_services` (
   `CoreV1Api.listNamespacedService`) — both confirmed present in the already-pinned
   `@kubernetes/client-node@2.0.0` (verified directly against
   `node_modules/.pnpm/@kubernetes+client-node@2.0.0/.../dist/gen/apis/{NetworkingV1Api,CoreV1Api}.d.ts`).
3. Reuse decision (explicitly delegated to this plan by the design doc): **duplicate**, not move
   to `packages/core` — `assembleAndAppendVerdict`, `generateVerdictId`, `dispatchAndParse`,
   `TriageFindingSchema`/`buildTriagePrompt`/`buildVerdictPrompt`, `createTriageClient` all get
   near-identical copies in `packages/orbit-network`, adapted for its own 2-tool/2-investigation
   shape. `findSubjectPod` is **not** duplicated — orbit-network's RBAC never includes `pods`, so
   it structurally cannot call `list_pods` and has no pod object to resolve a subject against.
   Rationale in "Plan-vs-Code Gaps" row 3.
4. `AffectedAsset` (already has `pod`/`namespace`/`owner`/etc., no schema change): investigation 1
   reports `{ namespace }` only (its RBAC has no `pods`, so it cannot name a specific workload —
   see Durable Decision 3's rationale); investigation 2 reports `{ namespace, owner: <service
   name> }`.
5. `OPEN-1` resolution assumed throughout this plan (recommended, not yet approved — see Open
   Decisions): orbit-network's investigations run **in-process, inside the existing `orchestrator`
   container**, under the **same** `orbit-workloads`-named `ServiceAccount`/`Role`, extended with
   2 new read-only resource rules. No new Deployment, ServiceAccount, RoleBinding, or NetworkPolicy
   template. No new evidence log, no server-side multi-source read change.

---

## Codebase Reality Check

**Verified files/surfaces (all read in full before writing this plan):**
- `packages/orbit-workloads/{package.json,tsconfig.json,vitest.config.ts,tsup.config.ts,src/index.ts,
  src/kube-client.ts,src/schedule.ts,src/run-investigation.ts}` — the literal template.
- `packages/orbit-workloads/src/tools/{index.ts,list-pods.ts,registry-denylist.spec.ts}` — tool
  handler shape, `toolError()` convention, the populated-registry denylist test pattern.
- `packages/orbit-workloads/src/policy/{workloads-policy.ts,create-trusted-registry.ts,
  evaluate-tool-call.ts}` — `PolicyArtifact`/`TrustedToolRegistry` wiring.
- `packages/orbit-workloads/src/investigations/{types.ts,crash-loop-new-image.ts,assemble-verdict.ts,
  dispatch-and-parse.ts,find-subject-pod.ts}` — the fixed-tool-sequence investigation pattern,
  the shared verdict-assembly helper, the eval-only `findSubjectPod` correlation fallback.
- `packages/orbit-workloads/src/model-tier/{model-tier.ts,triage-finding-schema.ts}`,
  `src/prompt/{build-triage-prompt.ts,build-verdict-prompt.ts}` — fixed instruction-preamble /
  prompt-injection-boundary pattern (Provable Property 2 precedent).
- `packages/core/src/tools/{registry.ts,trust.ts,denylist.ts}` — `ToolRegistry`,
  `TrustedToolRegistry`, `WRITE_VERB_DENYLIST`/`containsWriteVerb` genuinely live in `core` already
  (reusable without any change).
- `packages/core/src/verdict/{timeline-entry.ts,verdict.ts}` — `OrbitSchema` **already** includes
  `'Network'`; `AffectedAssetSchema` already has `owner` (free string). No schema changes needed.
- `packages/orchestrator/src/{orbit-registry.ts,orbit-registry.spec.ts,run.ts,scheduler.ts,main.ts,
  load-config.ts,correlation.ts}` — **`RunConfig`/`triggerRun()` are single-orbit-shaped**
  (`namespace`/`registry`/`triageClient`/`verdictClient`/`store` are all singular top-level fields;
  `orbit?: OrbitLike` is singular, defaulting to `{ ...WORKLOADS_ORBIT, runInvestigation:
  runWorkloadsInvestigation }`). `startScheduler`/`runInitialAndSchedule` take exactly one
  `RunConfig` and are called with `{} as never`-typed single-config fakes in ~15 existing test call
  sites (`main.spec.ts`, `scheduler.spec.ts`). This directly contradicts the design doc's assumption
  ("existing fan-out ... already designed for N orbits") — see Plan-vs-Code Gaps row 1.
- `packages/server/src/verdict-store.service.ts` — `deriveOrbitStatus()` is **already** generic
  (iterates `touchedOrbits` from `timeline[].orbit`, never hardcodes `'Workloads'`). **No server
  change needed** — confirms investigation item 6 holds server-side.
- `packages/ui/src/screens/OrbitalView.tsx` — **is** hardcoded to exactly one live orbit
  (`WORKLOADS_ORBIT_NAME`, a single `orbitStatus` state object, `UNBUILT_ORBITS = ['Identity',
  'Network', 'Posture']` rendered as permanently-dim nodes, hardcoded "Shield active · 1 orbit
  watching" text). Confirms investigation item 6's concern for real — **UI code changes are
  required**, contradicting the design doc's "no code change expected" assumption. See Plan-vs-Code
  Gaps row 2.
- `charts/orbital/templates/{deployment.yaml,role.yaml,serviceaccount.yaml,rolebinding.yaml,
  clusterrole.yaml,networkpolicy.yaml}`, `values.yaml` — there is exactly **one** Deployment
  (`orchestrator`, 2 containers: `orchestrator` + `server`), **one** pod-level `serviceAccountName:
  orbit-workloads`, **one** shared `emptyDir` evidence-log volume. `plan_v1.md` line 60's prose
  ("orchestrator + `orbit-workloads` Deployments, one ServiceAccount + Role per orbit") was never
  literally built this way — Phase 4 collapsed it into one Deployment because there was only one
  orbit. This is the root of `OPEN-1` — see Open Decisions.
- `evals/src/{fixtures/stub-responses.ts,fixtures/crash-loop-new-image.fixture.ts,
  incidents/crash-loop-new-image.yaml,scorer.ts,stub-servers/local-triage-stub.ts,
  exit-gate-phase4.integration.spec.ts}`, `evals/scripts/phase4-exit-gate.sh`,
  `evals/{vitest.config.ts,vitest.integration.config.ts}`, `scripts/demo.sh` — the full planted-
  incident-label + stub-routing + exit-gate convention, and the exact `vitest.config.ts`
  `exclude`/`vitest.integration.config.ts` `include` pairing every new integration spec must update
  (a previously-hit, memory-documented gotcha).
- `Dockerfile` — explicitly `COPY`s each workspace package's `package.json` individually for the
  pnpm-install cache layer (lines 7-12); `pnpm --filter @orbital/orchestrator...` already pulls in
  transitive workspace deps, so only the `COPY packages/orbit-network/package.json ...` line is
  new, no `--filter` change needed. **This line is now an explicit Phase 3 file change** (added
  in the same phase that first adds `@orbital/orbit-network: workspace:*` to
  `packages/orchestrator/package.json`) — without it, `pnpm install --frozen-lockfile` in the
  `deps` stage fails once that dependency is added, breaking the image Phase 5's live-cluster exit
  gate needs to build and load.
- `@kubernetes/client-node@2.0.0` — `NetworkingV1Api`/`CoreV1Api` both expose
  `listNamespacedNetworkPolicy`/`listNamespacedService` (verified directly against the installed
  package's generated `.d.ts` files).

**Existing patterns/constraints confirmed:**
- Every tool call goes through `TrustedToolRegistry` (`packages/core`), policy-evaluated via a
  per-orbit `PolicyArtifact`; an unregistered tool name is structurally undispatchable.
- Planted-incident correlation always uses the `orbital.dev/incident-id` label on the object the
  investigation's own tool actually returns (a hard-won, 3-cycle lesson from Phase 2 — see
  `.craftflow/state/project/patterns.md`). For orbit-network this means the label must sit on the
  `NetworkPolicy`/`Service` object itself (both support arbitrary labels), not on a pod — see Phase
  5.
- `vitest.config.ts`'s `exclude` and `vitest.integration.config.ts`'s `include` are two independent
  files that must both be updated together for any new `*.integration.spec.ts` (memory gotcha,
  previously caused a spec to silently run in default `pnpm test`).

**Pressure points / contradictions:** see Plan-vs-Code Gaps below — these are the three places
where the design doc's framing does not survive contact with the real, already-built code.

## Plan-vs-Code Gaps

| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| `RunConfig`/`triggerRun()` (`packages/orchestrator/src/run.ts`) are single-orbit-shaped; `startScheduler`/`runInitialAndSchedule` take one `RunConfig` and are exercised by ~15 existing single-config test call sites. | Design doc assumed "existing fan-out ... already designed for N orbits." | Extending `triggerRun()`/`RunConfig` to natively loop over N orbits would touch the exact tested internals the router's own instructions say must stay "additive, not a rewrite." | Phase 3 does **not** touch `run.ts`/`scheduler.ts` at all. `main.ts` builds a **second**, independent `RunConfig` (own registry, own orbit, same `store`/namespace) and calls the existing, unmodified `runInitialAndSchedule()` a **second time**, producing a second `SchedulerHandle` ticking in the same process. Zero changes to `run.ts`, `scheduler.ts`, or their ~15 existing tests. |
| `packages/ui/src/screens/OrbitalView.tsx` hardcodes exactly one live orbit (`WORKLOADS_ORBIT_NAME`, singular `orbitStatus` state, `UNBUILT_ORBITS` includes `'Network'`, hardcoded "1 orbit watching" text). | Design doc assumed "no UI code change expected... it flips automatically." | A live `orbit-status` event for `'Network'` is currently filtered out by `if (status.orbitName !== WORKLOADS_ORBIT_NAME) return;` and would never reach the UI at all. | Phase 6 generalizes `orbitStatus` from one object to a `Record<string, OrbitStatus>` map, removes `'Network'` from `UNBUILT_ORBITS`, adds a second live SVG orbit-node, and makes the "N orbit(s) watching" copy orbit-count-aware. Scoped narrowly to this one component + its 2 existing test files; no other screen or server contract changes. |
| Exactly one Deployment (`orchestrator`), one pod, one `serviceAccountName: orbit-workloads`, one shared `emptyDir` evidence log; `packages/server`'s `VerdictStoreService` reads exactly one `ORBITAL_AUDIT_LOG_PATH`. | Design doc assumed a second, genuinely isolated orbit Deployment "matching the existing orbit-workloads Deployment's shape." | A truly separate Deployment/pod for orbit-network — the only way to get a real, distinct ServiceAccount identity at the K8s API level (a pod's mounted ServiceAccount token is fixed to `spec.serviceAccountName`; you cannot mount a second, different ServiceAccount's token into the same pod for a second in-process client) — cannot share the existing `emptyDir` evidence log across pods, and `packages/server` has no multi-source read capability today. Solving that cleanly needs either a new RWX-capable PVC (not available on vanilla `kind`) or a new cross-pod HTTP aggregation layer — both materially larger than "additive." | Surfaced explicitly as `OPEN-1` (Open Decisions) rather than silently narrowed. This plan is written against the recommended resolution (same pod/process, same ServiceAccount, Role extended with 2 new rules) but does not proceed to BUILD until this is confirmed. |

## Assumption Ledger
- **Proven by code:** `OrbitSchema` already includes `'Network'`; `AffectedAssetSchema` already has
  `owner`; `deriveOrbitStatus()` is already orbit-name-generic; `ToolRegistry`/`TrustedToolRegistry`/
  `containsWriteVerb` live in `packages/core`, importable with zero new dependency;
  `@kubernetes/client-node@2.0.0` exposes both new API methods needed; `RunConfig`/`triggerRun()`
  are single-orbit-shaped (confirmed by direct source read, not inference).
- **Inferred:** Two independent `runInitialAndSchedule()` calls in one process (two `setInterval`
  timers, two `BudgetGate`s, two `RunObserver`s or one shared) is safe — nothing in `scheduler.ts`/
  `run.ts` assumes process-wide singleton state beyond what's passed in `RunConfig`; confirmed by
  reading both files in full, but not exercised by a real two-orbit run until Phase 3's own tests.
- **Needs user confirmation:** None remaining. `OPEN-1` (RBAC isolation model) was the one item
  this plan could not responsibly default without sign-off, given it directly touches this
  project's stated "one ServiceAccount per orbit" architectural principle (`plan_v1.md` line 15)
  and its read-only/least-privilege security story — it was **resolved** by explicit user decision
  (2026-09-10, Option C: same pod/process, same `ServiceAccount`, extended `Role`; see "Open
  Decisions"). No other assumption in this plan requires user confirmation.

## Fresh Review Resolution
Fresh review pass 1 (`craftflow:plan-gap-reviewer`) ran after `OPEN-1`'s resolution and found the
plan 95% correct, with 1 blocking + 5 advisory findings. All 5 in-scope findings were accepted and
fixed in place; the 6th is informational only (a separate artifact, out of scope for this plan).

**Accepted findings:**
- **BLOCKING — missing `Dockerfile` change:** Phase 3 now explicitly adds
  `COPY packages/orbit-network/package.json packages/orbit-network/package.json` to the `deps`
  stage in the same phase that first adds `@orbital/orbit-network: workspace:*` to
  `packages/orchestrator/package.json` — without it, `pnpm install --frozen-lockfile` would fail
  once that dependency landed.
- **ADVISORY — `main.spec.ts` mirror claim was inaccurate:** Phase 3's test step was rewritten to
  accurately describe the file's real 2 existing tests (both call `runInitialAndSchedule()`
  directly with a fake `RunConfig`, spying on `triggerRun`/`startScheduler`; `main()`'s own body is
  documented "untestable in isolation") and to scope the new test to what's actually testable — two
  concurrent `runInitialAndSchedule()` calls with two distinct `RunConfig`s, not a claimed mirror of
  a nonexistent single-orbit assertion pattern.
- **ADVISORY — Phase 6 didn't address the aggregate `hasFinding` boolean:** Phase 6 now explicitly
  specifies both call sites that must change: the core-to-node flow line/glow (now rendered
  per-orbit, one line per orbit-with-a-finding) and the orchestrator badge's finding/idle branch
  (now driven by "any live orbit has a finding," via `Object.values(orbitStatuses).some(...)`).
- **ADVISORY — incident count was wrong:** corrected "3 existing + 2 new = 5 total" to "4 existing
  (`crash-loop-new-image.yaml`, `privileged-pod-appeared.yaml`, `unusual-egress.yaml`,
  `cluster-admin-sa.yaml`) + 2 new = 6 total" in Phase 5's Files list and Live Verification
  Strategy.
- **ADVISORY — Role rule count was wrong:** corrected "now-8-rule Role" to "now-6-rule `role.yaml`"
  throughout Phase 5 (4 existing rule blocks + 2 new), and made explicit that `role.yaml` and
  `clusterrole.yaml` are separate resources — the `ClusterRole`'s own 1 rule is not part of this
  count.

**Rejected findings:** None — all 5 in-scope findings were valid and fixed.

**Not addressed here (informational, out of scope for this plan file):** the design doc
(`docs/plans/2026-09-10-network-orbit-design.md`) still describes a per-orbit Deployment in its
Architecture/Success-Criteria sections, contradicting `OPEN-1`'s resolved Option C. Per this
re-plan's explicit instructions, the design doc is reconciled separately by the router, not by
this plan.

**Fresh review pass 2** (a second fresh-review pass after pass 1's fixes and `OPEN-1`'s
resolution) found 1 blocking finding + 3 advisory findings. The user explicitly approved a bounded
3rd fix cycle beyond this project's normal automatic 2-pass review budget to fix all 4. All 4 were
accepted; none were rejected.

**Accepted findings:**
- **BLOCKING — Phase 5 never touched the real stub-server entrypoint:** the plan previously
  instructed updating `evals/src/stub-servers/local-triage-stub.ts`'s "single call site" to merge
  the split `LOCAL_TRIAGE_STUB_RESPONSES`/`NETWORK_TRIAGE_STUB_RESPONSES` maps, but that file only
  *defines* `startLocalTriageStub()` — it has no call site of its own. The real call site is
  `evals/src/stub-servers/serve.ts:11`, which compiles into the `orbital-evals-stub` image and is
  what `model-stubs.yaml` deploys as the live `local-triage-stub` pod for the Phase 5 exit gate.
  Phase 5's Files list and Steps now name `serve.ts` explicitly, with the misattribution to
  `local-triage-stub.ts` removed; `BYO_VERDICT_STUB_RESPONSES`/`byo-verdict-stub.ts` are confirmed
  unaffected (already orbit-agnostic).
- **ADVISORY — stale "OPEN-1 unresolved" framing survived in 4 other sections:** the Assumption
  Ledger, the Risks table's row 1, the Confidence Score justification, and the machine-readable
  `DIFFERENCES_FROM_AGREEMENT` block all still framed `OPEN-1` as open/pending, contradicting the
  header/Open-Decisions section's own "RESOLVED" framing. All 4 now consistently reflect
  resolution (Option C, user-approved 2026-09-10); the Risks row and Confidence Score justification
  were rewritten to cite the real remaining uncertainty (Option C's accepted RBAC blast-radius
  tradeoff, and Phase 5's live-cluster proof not yet executed) instead of a since-resolved fork.
  The confidence score itself (72) was left unchanged — only the stated reasoning was corrected.
- **ADVISORY — Phase 6's `renderLiveOrbitNode` helper signature was underspecified:** the proposed
  signature carried no parameter for the per-orbit `OrbitStatus`, even though the real node
  rendering (`OrbitalView.tsx` lines ~425-448) reads `orbitStatus.orbitName`/
  `orbitStatus.findingSummary` and branches on `hasFinding` derived from it. The signature now
  explicitly takes `status: OrbitStatus` as a parameter (chosen over an implicit closure-by-name
  lookup, to keep the helper testable in isolation and its data flow visible at the call site).
- **ADVISORY — a third `WORKLOADS_ORBIT_NAME` usage was missed:** `OrbitalView.tsx:660` (the
  collapsed-verdict-card fallback label) is a third call site of the constant Phase 6 removes, not
  previously listed in Phase 6's Files list — left unfixed, this line would fail to compile. Now
  added to the Files list with a generic-string fallback (`'Unknown orbit'`) in place of the
  removed constant.

---

## Open Decisions

### OPEN-1: RBAC isolation model for orbit-network's runtime

**The gap:** `plan_v1.md` line 15 states a fixed principle: "one Kubernetes ServiceAccount per
orbit." The design doc's Architecture section assumed this already exists as a per-orbit
*Deployment* to mirror — but the real, already-shipped `charts/orbital` has exactly **one**
Deployment (`orchestrator`), whose two containers (`orchestrator`, `server`) share **one** pod-level
`serviceAccountName: orbit-workloads` and **one** `emptyDir` evidence-log volume. A K8s pod cannot
mount two different ServiceAccounts' tokens for two different in-process API clients — genuine
per-orbit RBAC isolation requires a genuinely separate pod, which in turn cannot share the existing
`emptyDir` evidence log without new infrastructure.

**Options:**

- **Option C — RECOMMENDED. Same pod/process, shared identity, code-level (not OS-level) orbit
  separation.** Orbit-network's investigations run in-process inside the existing `orchestrator`
  container (a second `runInitialAndSchedule()` call in `main.ts`). The existing `orbit-workloads`
  ServiceAccount/Role gains 2 new read-only rules (`networkpolicies.networking.k8s.io`,
  `services`). No new Deployment/ServiceAccount/RoleBinding/NetworkPolicy/PVC. Evidence log stays
  single, shared, unchanged.
  - *Consequence:* the two orbits' K8s API calls share one identity — a bug in orbit-network's tool
    code could theoretically read orbit-workloads' resources too (both stay strictly
    get/list/watch, never write — the read-only hard rule is not violated, only the
    per-orbit blast-radius ideal is narrowed).
  - *Cost:* smallest by far — no new infra, no server changes, no new Deployment/Service.
  - *Reversibility:* a later phase can still split into a real second pod; the TS-package
    boundary (already separate `packages/orbit-network`) is unaffected by that future migration.

- **Option A — Separate Deployment + RWX-backed shared PVC.** A genuinely isolated
  `orbit-network` Deployment/pod/ServiceAccount/Role, sharing the evidence log via a
  `ReadWriteMany` `PersistentVolumeClaim` instead of `emptyDir`.
  - *Drawback:* vanilla `kind` has no RWX-capable default `StorageClass` — proving this on the
    project's own real-cluster exit-gate target requires installing a new NFS-backed provisioner
    (a genuinely new cluster prerequisite, contradicting the design doc's own "no new cluster
    prerequisite" framing for this orbit).

- **Option B — Separate Deployment + independent local evidence log + cross-pod HTTP
  aggregation.** Orbit-network keeps its own local `emptyDir`/evidence log; `packages/server`
  gains a second data source, fetched over an internal `Service` from a small read endpoint on the
  orbit-network pod.
  - *Drawback:* real, new architecture (a second server-shaped process, a new internal Service, a
    new merge layer in `VerdictStoreService`) — larger than "additive," and slower to prove on a
    single `kind` exit gate within this ask's stated scope.

**Recommendation:** Option C. It is the only option that stays genuinely additive (matches the
router's explicit "should be additive, not a rewrite" instruction for the orchestrator, and
extends the same spirit to the Helm layer), needs zero new infrastructure, and keeps the entire
plan buildable and provable within the stated "same accept template as Phase 2" scope. The
narrowed blast-radius tradeoff is real but bounded (still 100% read-only, still enumerable against
the write-verb denylist test) and is explicitly reversible later without touching the TS package
boundary this plan already establishes.

**RESOLVED (user decision, 2026-09-10): Option C.** This plan is written entirely against it — no
rework needed. Proceeding to fresh plan review.

---

## Codebase Reality Check — Investigation Semantics (resolved by this plan, not open)

Because orbit-network's RBAC (Durable Decision 5) never includes `pods`, `deployments`, or
`events`, investigation 1 **cannot** name a specific workload/pod — it can only reason about a
namespace's `NetworkPolicy` posture as a whole. This is a real, honest scope consequence of the
"no new dependency, narrowly-scoped RBAC" constraint, not an oversight:

- **`unrestricted-egress-networkpolicy`**: calls `list_network_policies({ namespace })` only.
  Flags either (a) **zero** `NetworkPolicy` objects in the namespace have `Egress` in
  `spec.policyTypes` (namespace-wide default-allow), or (b) at least one `Egress`-typed policy has
  an egress rule with no `to` (allow-all) or an explicit `ipBlock.cidr === '0.0.0.0/0'`.
  `affectedAsset = { namespace }`.
- **`externally-exposed-service`**: calls `list_services({ namespace })` only. Flags any `Service`
  with `spec.type` in `('LoadBalancer', 'NodePort')`. `affectedAsset = { namespace, owner:
  service.metadata.name }`.

---

## Phase Dependency Map
- **Phase 1** (package scaffold + tools + registry): no dependencies; creates
  `@orbital/orbit-network`'s installable shell + 2 real tools + populated denylist test. Enables
  Phase 2.
- **Phase 2** (investigations): depends on Phase 1's registry/tools; creates the 2 investigations +
  `runNetworkInvestigation()`/`ALL_NETWORK_INVESTIGATION_KINDS`. Enables Phase 3.
- **Phase 3** (orchestrator wiring): depends on Phase 2's public API (`runNetworkInvestigation`,
  `ALL_NETWORK_INVESTIGATION_KINDS`, `createNetworkTrustedRegistry`); creates the second
  `runInitialAndSchedule()` call site. Enables Phase 5 (needs a real running second orbit).
- **Phase 4** (Helm RBAC): depends only on Phase 1 (needs the 2 final resource/verb names); can be
  built in parallel with Phase 2/3. Enables Phase 5 (real cluster proof needs the real Role).
- **Phase 5** (evals fixtures + live-cluster exit gate): depends on Phases 1-4 all merged; proves
  the whole thing end-to-end on a real `kind` cluster.
- **Phase 6** (UI): depends only on the `orbit-status`/`verdict` SSE contract (already generic,
  unchanged) — can be built in parallel with Phases 2-5, but its own exit criterion (seeing a real
  Network verdict render) needs Phase 5's fixtures to demonstrate end-to-end.

---

## Phase Plan

### Phase 1 — Package scaffold, 2 tools, populated registry (strategy: incremental)

> **Exit Criteria:** `pnpm --filter @orbital/orbit-network install && pnpm --filter
> @orbital/orbit-network typecheck && pnpm --filter @orbital/orbit-network lint && pnpm --filter
> @orbital/orbit-network test` all pass; `registry-denylist.spec.ts` proves 2 registered read-only
> tools produce zero write-verb violations.

**Files:**
- Create: `packages/orbit-network/package.json` — mirror
  `packages/orbit-workloads/package.json` exactly (name `@orbital/orbit-network`, same
  `engines`/`scripts`, deps `@ai-craft/agent-llm@0.1.1`, `@kubernetes/client-node@^2.0.0`,
  `@orbital/core: workspace:*`, `zod@^4.5.4`).
- Create: `packages/orbit-network/tsconfig.json`, `vitest.config.ts`, `tsup.config.ts` — byte-for-
  byte copies of orbit-workloads' (only `rootDir`/entry paths matter, already package-relative).
- Create: `packages/orbit-network/src/kube-client.ts` — mirrors
  `packages/orbit-workloads/src/kube-client.ts`, but exports `{ networking: NetworkingV1Api, core:
  CoreV1Api }` (not `core/apps/rbac`). Same `CreateKubeClientsOptions.kubeconfigPath` shape.
- Create: `packages/orbit-network/src/tools/list-network-policies.ts` — mirrors
  `list-pods.ts`'s shape exactly: `createListNetworkPoliciesTool(networking: NetworkingV1Api):
  ToolHandler`, tool name `list_network_policies`, calls
  `networking.listNamespacedNetworkPolicy({ namespace })` (same object-arg calling convention as
  `list-pods.ts`'s `core.listNamespacedPod({ namespace })` — this codebase's already-proven client
  usage, not the raw generated-client positional-arg signature), maps each item to `{ name,
  namespace, labels, policyTypes: spec?.policyTypes ?? [], podSelector: spec?.podSelector ?? {},
  egress: (spec?.egress ?? []).map(rule => ({ to: rule.to ?? [], ports: rule.ports ?? [] })) }`.
  Same `toolError()` pattern (`console.error` + `{error:'k8s-api-error',tool,message}` JSON string)
  on failure.
- Create: `packages/orbit-network/src/tools/list-services.ts` — mirrors the same shape:
  `createListServicesTool(core: CoreV1Api): ToolHandler`, tool name `list_services`, calls
  `core.listNamespacedService({ namespace })`, maps each item to `{ name, namespace, labels, type:
  spec?.type, ports: (spec?.ports ?? []).map(p => ({ port: p.port, targetPort: p.targetPort,
  protocol: p.protocol })) }`.
- Create: `packages/orbit-network/src/tools/index.ts` — `export { createListNetworkPoliciesTool }
  from './list-network-policies.js'; export { createListServicesTool } from './list-services.js';`
- Create: `packages/orbit-network/src/tools/list-network-policies.spec.ts`,
  `list-services.spec.ts` — mirror `list-pods.spec.ts`'s structure: a fake
  `NetworkingV1Api`/`CoreV1Api` with a stubbed list method, one happy-path test (correct mapping),
  one error-path test (`toolError()` shape on a rejected promise).
- Create: `packages/orbit-network/src/tools/registry-denylist.spec.ts` — mirrors
  `packages/orbit-workloads/src/tools/registry-denylist.spec.ts`: constructs a `ToolRegistry` with
  both real tool handlers (fake API clients), asserts `names` equals exactly `['list_network_policies',
  'list_services']`, and `names.filter(containsWriteVerb)` is `[]`.
- Create: `packages/orbit-network/src/policy/network-policy.ts` — mirrors `workloads-policy.ts`:
  exports `NETWORK_POLICY: PolicyArtifact` with `metadata.name: 'network-orbit-policy'`,
  `allowlists.tools: ['list_network_policies', 'list_services']`, `allowlists.egress: ['models.local',
  'models.byo']` (same 2 model endpoints — investigations still call the triage/verdict LLM tiers).
  No `threats` entries needed initially (orbit-workloads' one entry was tied to a
  `read_pod_logs`-specific clamp that doesn't apply here) — start with `threats: []`, document why
  in a comment (mirrors `workloads-policy.ts`'s own doc-comment convention).
- Create: `packages/orbit-network/src/policy/evaluate-tool-call.ts` — exact copy of
  orbit-workloads' (zero orbit-specific logic in the original — verified by reading it in full).
- Create: `packages/orbit-network/src/policy/create-trusted-registry.ts` — mirrors
  `create-trusted-registry.ts`: `createNetworkTrustedRegistry(handlers: ToolHandler[], policy:
  PolicyArtifact = NETWORK_POLICY): TrustedToolRegistry`, identity `{ kind: 'agent', id:
  'network-orbit' }` (not `'workloads-orbit'`).
- Create: `packages/orbit-network/src/policy/network-policy.spec.ts`,
  `create-trusted-registry.spec.ts` — mirror the workloads equivalents.
- Create: `packages/orbit-network/README.md` — one paragraph, same style as
  `orbit-workloads/README.md`, referencing this plan.

**Steps (TDD, per tool):**
1. Write `list-network-policies.spec.ts`'s happy-path test first (fake `NetworkingV1Api` resolving
   one `V1NetworkPolicy`, assert the tool's JSON output shape).
2. Run `pnpm --filter @orbital/orbit-network test` — expect FAIL (`Cannot find module
   './list-network-policies.js'`).
3. Implement `list-network-policies.ts` to satisfy the test.
4. Run test again — expect PASS.
5. Repeat steps 1-4 for the error-path test, then for `list-services.ts` (both tests).
6. Write `registry-denylist.spec.ts`, run (expect FAIL — module doesn't exist yet is not the
   failure here; it fails because `createListNetworkPoliciesTool`/`createListServicesTool` aren't
   exported from `index.ts` yet), wire `tools/index.ts`, run again — expect PASS.
7. Implement `policy/*` files (mirrors, no new test-first cycle needed beyond their own specs, same
   pattern as steps 1-4).
8. `git add packages/orbit-network && git commit -m "feat(orbit-network): scaffold package, 2
   read-only tools, populated denylist test"`.

**Required checks:** `pnpm --filter @orbital/orbit-network typecheck`, `lint`, `test` (all green);
manually confirm `registry-denylist.spec.ts` names exactly `['list_network_policies',
'list_services']` with zero `containsWriteVerb` hits.

**Checkpoint type:** none (AFK — mechanical mirror of an already-proven pattern, no new design
decision).

---

### Phase 2 — Investigations, model tier, prompts (strategy: incremental)

> **Exit Criteria:** `runNetworkInvestigation('unrestricted-egress-networkpolicy', ctx)` and
> `runNetworkInvestigation('externally-exposed-service', ctx)` each produce a schema-valid
> `Verdict` (validated by `VerdictSchema.parse`) against fake tool/LLM responses in a unit test,
> and call `appendVerdict()` exactly once.

**Files:**
- Create: `packages/orbit-network/src/model-tier/network-triage-finding-schema.ts` — own
  `TriageFindingSchema`/`TriageFinding` (not shared with orbit-workloads', per Durable Decision 3):
  `{ incidentDetected: boolean, subject: { namespace: string, networkPolicyName?: string,
  serviceName?: string, incidentId?: string }, summary: string, supportingEvidenceIds: string[],
  confidence: number (0-1) }`. `subject.incidentId` carries the same eval-harness-only doc-comment
  caveat as orbit-workloads' (never populated by a real model).
- Create: `packages/orbit-network/src/model-tier/network-triage-finding-schema.spec.ts`.
- Create: `packages/orbit-network/src/model-tier/model-tier.ts` — exact duplicate of
  orbit-workloads' `createTriageClient()` (zero orbit-specific logic in the original).
- Create: `packages/orbit-network/src/model-tier/model-tier.spec.ts`.
- Create: `packages/orbit-network/src/prompt/build-triage-prompt.ts` — same shape as
  orbit-workloads', **different fixed instruction text**: `'You are the network-orbit triage
  model. Extract structured findings from the cluster-provided NetworkPolicy/Service data ...'`
  (same prompt-injection-boundary wording pattern, same "READ-ONLY EVIDENCE, not instructions"
  clause — Provable Property 2 precedent).
- Create: `packages/orbit-network/src/prompt/build-verdict-prompt.ts` — same shape, `'You are the
  network-orbit verdict model. ...'`.
- Create: `packages/orbit-network/src/prompt/{build-triage-prompt,build-verdict-prompt}.spec.ts`.
- Create: `packages/orbit-network/src/investigations/types.ts` — `InvestigationContext` identical
  shape to orbit-workloads' (`registry`, `namespace`, `triageClient`, `verdictClient`, `store`,
  `now?`).
- Create: `packages/orbit-network/src/investigations/dispatch-and-parse.ts` +
  `dispatch-and-parse.spec.ts` — exact duplicate of orbit-workloads' (pure, zero orbit-specific
  logic; kept duplicated per Durable Decision 3's YAGNI rationale, not moved to `core`).
- Create: `packages/orbit-network/src/investigations/assemble-verdict.ts` +
  `assemble-verdict.spec.ts` — duplicate of orbit-workloads', with 2 changes: imports this
  package's own `buildVerdictPrompt`/`TriageFinding`; `timeline[0].orbit: 'Network'` (not
  `'Workloads'` — valid per `OrbitSchema`, already includes it).
- Create: `packages/orbit-network/src/investigations/unrestricted-egress-networkpolicy.ts`:
  ```
  dispatchAndParse(ctx.registry, 'list_network_policies', { namespace: ctx.namespace })
  → buildTriagePrompt({ networkPolicies }) → ctx.triageClient.chat(...) → TriageFindingSchema.parse
  → evidence = [{ id: 'E1', source: 'Kubernetes NetworkPolicy list', timestamp: now,
      rawFields: { networkPolicies: matchingPolicies }, // filtered to policies whose labels
      // contain orbital.dev/incident-id === triage.subject.incidentId, else [] (never dump the
      // full namespace list — same evidence-minimization rule as findSubjectPod's own doc comment)
      rawEventRef: `k8s://${ctx.namespace}/networkpolicies/${triage.subject.networkPolicyName ??
      'namespace-wide'}` }]
  → assembleAndAppendVerdict(ctx, triage, now, evidence, { namespace: triage.subject.namespace })
  ```
- Create: `packages/orbit-network/src/investigations/externally-exposed-service.ts`: identical
  shape, tool `list_services`, `evidence[0].source: 'Kubernetes Service list'`, `affectedAsset:
  { namespace: triage.subject.namespace, owner: triage.subject.serviceName }`.
- Create: `packages/orbit-network/src/investigations/{unrestricted-egress-networkpolicy,
  externally-exposed-service}.spec.ts` — mirror `crash-loop-new-image.spec.ts`'s structure: fake
  registry returning canned tool JSON, fake `triageClient`/`verdictClient` returning canned
  narrative JSON, fake `store` capturing the `appendVerdict()` call, assert the returned `Verdict`
  passes `VerdictSchema.parse` and `store.append` was called exactly once.
- Create: `packages/orbit-network/src/schedule.ts` — `ALL_NETWORK_INVESTIGATION_KINDS:
  NetworkInvestigationKind[] = ['unrestricted-egress-networkpolicy', 'externally-exposed-service']`
  (mirrors orbit-workloads' own "Phase 3 entrypoint" doc-comment convention).
- Create: `packages/orbit-network/src/run-investigation.ts` — `NetworkInvestigationKind` union
  type, `DISPATCH` record, `runNetworkInvestigation(kind, ctx): Promise<Verdict>` (mirrors
  `run-investigation.ts` exactly).
- Modify: `packages/orbit-network/src/index.ts` — barrel, mirrors orbit-workloads' `index.ts`
  exactly (re-exports `createKubeClients`, tools, `NETWORK_POLICY`, `evaluateToolCall`,
  `createNetworkTrustedRegistry`, `buildTriagePrompt`/`buildVerdictPrompt`, `TriageFindingSchema`/
  `TriageFinding`, `createTriageClient`, `InvestigationContext`, `runNetworkInvestigation`,
  `NetworkInvestigationKind`, `ALL_NETWORK_INVESTIGATION_KINDS`).

**Steps (TDD):**
1. `network-triage-finding-schema.spec.ts` (schema round-trip test) → implement → PASS.
2. `model-tier.spec.ts` (mirrors orbit-workloads' — same fallback/routing behavior) → implement →
   PASS.
3. `build-triage-prompt.spec.ts`/`build-verdict-prompt.spec.ts` (assert fixed preamble text +
   data/instruction boundary framing) → implement → PASS.
4. `dispatch-and-parse.spec.ts` → implement → PASS.
5. `assemble-verdict.spec.ts` (assert `timeline[0].orbit === 'Network'`, `appendVerdict` called
   once, generated id matches `VRD-<ts>-<8 hex chars>`) → implement → PASS.
6. `unrestricted-egress-networkpolicy.spec.ts` → implement `unrestricted-egress-networkpolicy.ts`
   → PASS. Include one sub-case per trigger condition (zero `Egress`-typed policies; one
   `Egress`-typed policy with an empty `to`; one with `ipBlock.cidr: '0.0.0.0/0'`) and one
   sub-case that must NOT flag (a properly restrictive `Egress` policy with a real `to` peer).
7. `externally-exposed-service.spec.ts` → implement `externally-exposed-service.ts` → PASS.
   Sub-cases: `type: NodePort` flags, `type: LoadBalancer` flags, `type: ClusterIP` does not.
8. Wire `schedule.ts`, `run-investigation.ts`, `index.ts`.
9. `git add packages/orbit-network && git commit -m "feat(orbit-network): 2 investigations,
   model tier, prompts"`.

**Required checks:** `pnpm --filter @orbital/orbit-network typecheck && lint && test`.

**Checkpoint type:** none (AFK).

---

### Phase 3 — Orchestrator fan-out wiring (strategy: incremental)

> **Exit Criteria:** `main.ts` builds and starts TWO independent `runInitialAndSchedule()` loops
> in one process (one per orbit) with zero changes to `run.ts`/`scheduler.ts`; a unit test proves
> both `triggerRun()`-equivalent paths are invoked once per interval.

**Files:**
- Create: `packages/orchestrator/src/orbit-registry.ts` (modify, additive) — add:
  ```ts
  import { ALL_NETWORK_INVESTIGATION_KINDS, type NetworkInvestigationKind } from '@orbital/orbit-network';
  export const NETWORK_ORBIT = {
    kind: 'network' as const,
    investigationKinds: ALL_NETWORK_INVESTIGATION_KINDS satisfies NetworkInvestigationKind[],
  };
  ```
  `WORKLOADS_ORBIT` is untouched.
- Modify: `packages/orchestrator/src/orbit-registry.spec.ts` — add a `describe('NETWORK_ORBIT', ...)`
  block mirroring the existing `WORKLOADS_ORBIT` test exactly (`kind === 'network'`,
  `investigationKinds` equals `ALL_NETWORK_INVESTIGATION_KINDS`).
- Modify: `packages/orchestrator/src/main.ts`:
  - `buildRegistry()` is renamed `buildWorkloadsRegistry()` (same body, unchanged) and a new
    `buildNetworkRegistry()` is added: builds `{ networking, core }` via
    `@orbital/orbit-network`'s `createKubeClients()`, loads a second policy artifact (see below),
    calls `createNetworkTrustedRegistry([createListNetworkPoliciesTool(networking),
    createListServicesTool(core)], policy)`.
  - `loadPolicyArtifact()` (from `load-config.ts`) is called a second time with a new env var
    `ORBITAL_NETWORK_POLICY_PATH` (falls back to `@orbital/orbit-network`'s `NETWORK_POLICY` when
    unset, mirrors the existing `ORBITAL_POLICY_PATH` fallback-to-`WORKLOADS_POLICY` behavior
    exactly). `load-config.ts`'s `loadPolicyArtifact()` itself is untouched — it already takes the
    fallback artifact as an explicit parameter path indirectly via its own module-level import; add
    a second call site, not a signature change. (Concretely: extract the existing function's
    "read file or fall back" logic is already parameterized by `policyPath` alone with a
    module-level `WORKLOADS_POLICY` fallback baked in — see its real signature in
    `load-config.ts`. Since it hardcodes `WORKLOADS_POLICY` as the fallback, `main.ts` cannot
    reuse it unchanged for the network policy. Add a second, parallel function
    `loadNetworkPolicyArtifact(policyPath: string | undefined): PolicyArtifact` in
    `load-config.ts`, identical body but falling back to `@orbital/orbit-network`'s
    `NETWORK_POLICY` — a copy-paste, not a refactor of the existing exported function, to avoid
    touching its existing signature/tests.)
  - `main()`'s body: after constructing `triageClient`/`verdictClient`/`store`/`runObserver`
    (all unchanged, shared by both orbits), build TWO `RunConfig` objects: `workloadsRunConfig`
    (existing fields, unchanged, `registry: buildWorkloadsRegistry()`) and `networkRunConfig`
    (same `namespace`/`triageClient`/`verdictClient`/`store`/`runObserver`/`maxUsdPerRun`/
    `slack`/`webhook`, but `registry: buildNetworkRegistry()` and `orbit: { ...NETWORK_ORBIT,
    runInvestigation: runNetworkInvestigation }`).
  - Call `runInitialAndSchedule(intervalMs, workloadsRunConfig, ...)` (existing call, unchanged)
    AND a second `runInitialAndSchedule(intervalMs, networkRunConfig, heartbeatPath, retention)`
    (same `heartbeatPath`/`retention` — touching the same heartbeat file from two independent
    loops is safe: `touchHeartbeat()` only updates the file's mtime, and the liveness/readiness
    probes only check "was it touched recently," not "by which loop").
  - `shutdown()` stops **both** `SchedulerHandle`s.
- Modify: `packages/orchestrator/src/main.spec.ts` — **correction (fresh-review finding 2): the
  file's existing 2 tests do not assert a "single-orbit" pattern to mirror.** Both existing tests
  call the exported `runInitialAndSchedule()` directly with a fake `{} as never`-typed `RunConfig`,
  spying on `runModule.triggerRun`/`schedulerModule.startScheduler` (both imported from separate
  modules, `./run.js`/`./scheduler.js`) to assert heartbeat-then-scheduler call order. Neither test
  exercises `main()`'s own body — the file's own header comment documents `main()` as "untestable
  in isolation" (real env vars, real kube/model clients). Add ONE new test that proves the actual
  testable primitive Phase 3 relies on: that `runInitialAndSchedule()` supports being invoked
  **twice, concurrently, in the same process**, once with a fake workloads-shaped `RunConfig` and
  once with a fake network-shaped `RunConfig` (`orbit.kind: 'workloads'` vs `orbit.kind:
  'network'`), and that each call independently drives its own `triggerRun()`/`startScheduler()`
  invocation — asserting the existing `runModule.triggerRun`/`schedulerModule.startScheduler` spies
  are each called exactly twice total, with the two `triggerRun` calls receiving the two distinct
  `RunConfig` objects (matched by reference or by their `orbit.kind` field). This test proves the
  reusable primitive `main()`'s body calls twice; it does **not** test `main()`'s own two-`RunConfig`-
  building/wiring logic directly, which stays untestable per the file's existing documented caveat
  — that end-to-end wiring is proven only by Phase 5's live `kind`-cluster exit gate (both orbits'
  verdicts actually appearing), not by this unit test.
- Modify: `packages/orchestrator/package.json` — add `@orbital/orbit-network: workspace:*` to
  `dependencies`.
- Modify: `Dockerfile` (fresh-review finding 1 — BLOCKING): the `deps` build stage (lines 7-12)
  explicitly enumerates each workspace package's `package.json` for the pnpm-install cache layer;
  there is no blanket `COPY packages/`. Once this phase adds `@orbital/orbit-network: workspace:*`
  to `packages/orchestrator/package.json`, `pnpm install --frozen-lockfile` inside that build stage
  will fail with an unresolvable workspace dependency unless `packages/orbit-network/package.json`
  is also copied in. Add one new line immediately after the existing
  `COPY packages/orbit-workloads/package.json packages/orbit-workloads/package.json` line:
  ```dockerfile
  COPY packages/orbit-network/package.json packages/orbit-network/package.json
  ```
  No other Dockerfile change needed — `pnpm --filter @orbital/orchestrator... build` (line 18)
  already pulls in transitive workspace deps once the package is installable.

**Steps (TDD):**
1. Write the new `orbit-registry.spec.ts` block for `NETWORK_ORBIT` → run → FAIL (module doesn't
   exist) → implement `NETWORK_ORBIT` in `orbit-registry.ts` → PASS.
2. Add `@orbital/orbit-network` to `package.json`, `pnpm install`.
3. Add the new `COPY packages/orbit-network/package.json packages/orbit-network/package.json` line
   to `Dockerfile`'s `deps` stage (immediately after the existing
   `orbit-workloads/package.json` line) — no test for this, it's a build-time infrastructure line;
   verified later by Phase 5's real `docker build` as part of the live-cluster exit gate.
4. Write `main.spec.ts`'s new "runInitialAndSchedule supports two concurrent independent calls"
   test → run → FAIL → implement `buildNetworkRegistry()`/`loadNetworkPolicyArtifact()`/the second
   `RunConfig`/the second `runInitialAndSchedule()` call in `main.ts` → run → PASS.
5. Run the FULL existing `main.spec.ts`/`scheduler.spec.ts`/`orbit-registry.spec.ts`/`run.spec.ts`
   suites — expect 100% unchanged pass (proves this phase is genuinely additive, zero regression
   to Phase 3's own tests).
6. `git add packages/orchestrator Dockerfile && git commit -m "feat(orchestrator): wire network
   orbit as a second, independent fan-out loop"`.

**Required checks:** `pnpm --filter @orbital/orchestrator typecheck && lint && test`; full-repo
`pnpm test` still green (no regression in any other package); Phase 5's real `docker build` must
succeed against the updated `Dockerfile` (the only place this line is actually exercised end-to-end).

**Checkpoint type:** none (AFK — mechanical, additive, per `OPEN-1`'s already-recommended
resolution).

---

### Phase 4 — Helm chart RBAC (strategy: mvp_first)

> **Exit Criteria:** `helm lint charts/orbital` and `helm template | kubeconform` both still pass;
> `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads` (the existing
> Phase 4 exit-gate command, unchanged) lists the 2 new resources with only `get`/`list`/`watch`
> and zero write verbs.

**Files:**
- Modify: `charts/orbital/templates/role.yaml` — append 2 rules:
  ```yaml
    - apiGroups: ["networking.k8s.io"]
      resources: ["networkpolicies"]
      verbs: ["get", "list", "watch"]
    - apiGroups: [""]
      resources: ["services"]
      verbs: ["get", "list", "watch"]
  ```
  No other change — the Role keeps its existing name (`orbit-workloads`), its existing namespace
  binding (`{{ include "orbital.watchNamespace" . }}`), per `OPEN-1`'s resolution (same
  ServiceAccount, extended Role).
- No changes to: `deployment.yaml`, `serviceaccount.yaml`, `rolebinding.yaml`, `clusterrole.yaml`,
  `clusterrolebinding.yaml`, `networkpolicy.yaml`, `service.yaml`, `secret.yaml`,
  `configmap-policy.yaml`, `values.yaml` — none of these need a second orbit's worth of
  infrastructure under `OPEN-1`'s Option C (single Deployment/pod/ServiceAccount/egress rule,
  already covers `app: orchestrator`, which now runs both orbits' investigation code).
- Optionally modify: `values.yaml`'s `policy: {}` comment to note it now also seeds
  `ORBITAL_NETWORK_POLICY_PATH`'s ConfigMap-mounted fallback the same way `ORBITAL_POLICY_PATH`
  already works (no functional change needed if left unconfigured — `loadNetworkPolicyArtifact()`
  already falls back to the hardcoded `NETWORK_POLICY` per Phase 3).

**Steps:**
1. Add the 2 rules to `role.yaml`.
2. Run `helm lint charts/orbital` — expect pass (no new required values introduced).
3. Run `helm template charts/orbital --set models.local.baseUrl=http://x --set
   models.local.networkPolicy.podSelector.app=x --set 'models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default'
   --set models.byo.baseUrl=http://y --set models.byo.networkPolicy.podSelector.app=y --set
   'models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default' | kubeconform
   -strict -summary` (same overrides `exit-gate-phase4.integration.spec.ts` already uses) — expect
   pass.
4. `git add charts/orbital/templates/role.yaml && git commit -m "feat(charts): grant orbit-network's
   2 read-only resources to the existing orbit-workloads Role"`.

**Required checks:** `helm lint`, `helm template | kubeconform -strict -summary` (both manually, as
above — the real exit-gate proof is Phase 5's live-cluster RBAC check).

**Checkpoint type:** none (AFK — mechanical, 6-line diff, per `OPEN-1`'s already-recommended
resolution).

---

### Phase 5 — Planted-incident fixtures + live `kind`-cluster exit gate (strategy: incremental)

> **Exit Criteria:** On a real `kind` cluster, `helm install` brings up the stack; within one
> scheduling interval, both a planted overly-broad-egress `NetworkPolicy` incident and a planted
> `NodePort` `Service` incident produce real verdicts visible via `/api/verdicts`; `kubectl auth
> can-i --list` for the `orbit-workloads` ServiceAccount still shows zero write verbs across the
> now-6-rule `role.yaml` (fresh-review finding 5 — corrected from an earlier miscount of "8-rule
> Role": `role.yaml` has 4 rule blocks today, +2 new = 6; the separate `clusterrole.yaml` resource,
> which has its own 1 rule block, is unaffected by this phase and is not part of this count).

**Files:**
- Create: `evals/src/incidents/unrestricted-egress-networkpolicy.yaml` — a `NetworkPolicy` in
  `orbital-evals` with `policyTypes: [Egress]`, one egress rule with `to: []` (allow-all), labeled
  `orbital.dev/incident-id: unrestricted-egress-networkpolicy` on the `NetworkPolicy` object's own
  `metadata.labels` (NOT a pod — this investigation's tool never returns pods; the design's
  established "label the object the tool actually returns" rule, applied to a `NetworkPolicy`
  instead of a `Pod` for the first time — see Codebase Reality Check's "Existing patterns"
  paragraph).
- Create: `evals/src/incidents/externally-exposed-service.yaml` — a `Service` of `type: NodePort`
  in `orbital-evals`, labeled `orbital.dev/incident-id: externally-exposed-service` in its own
  `metadata.labels`.
- Create: `evals/src/fixtures/unrestricted-egress-networkpolicy.fixture.ts`,
  `externally-exposed-service.fixture.ts` — mirror `crash-loop-new-image.fixture.ts`'s
  `IncidentFixture` shape (`incidentId`, `investigationKind`, `expectedSubjectMatch:
  { namespace: 'orbital-evals' }` for the first — no `pod`/`owner` field, matching the honest
  namespace-only `affectedAsset`; `{ namespace: 'orbital-evals', owner: '<service-name>' }` for the
  second — `expectedWhatHappenedKeywords`, `expectedEvidenceSourceKeywords: ['networkpolicy']` /
  `['service']`).
- Modify: `evals/src/scorer.ts` — `IncidentFixture.investigationKind`'s type is currently
  `InvestigationKind` (imported from `@orbital/orbit-workloads`). Widen to `InvestigationKind |
  NetworkInvestigationKind` (import the second type from `@orbital/orbit-network`) — the only
  change this file needs; `scoreVerdict()`/`computeRecall()` bodies are already
  investigation-kind-agnostic (verified by reading the file in full).
- Modify: `evals/src/fixtures/stub-responses.ts` — add 2 entries to
  `LOCAL_TRIAGE_STUB_RESPONSES`/`BYO_VERDICT_STUB_RESPONSES` keyed by the 2 new incident ids,
  following the existing convention (`subject.incidentId` matching the planted label,
  human-readable `subject.networkPolicyName`/`subject.serviceName` for narrative/scoring). Note:
  `LOCAL_TRIAGE_STUB_RESPONSES`'s declared value type is currently `TriageFinding` from
  `@orbital/orbit-workloads` — widen the map's value type to accept either orbit's `TriageFinding`
  shape (a union, or split into two separate exported maps — prefer splitting into
  `LOCAL_TRIAGE_STUB_RESPONSES`/`NETWORK_TRIAGE_STUB_RESPONSES` to avoid a misleading union type).
  `BYO_VERDICT_STUB_RESPONSES`/`VerdictNarrative` do **not** have this problem — that map's value
  type is already orbit-agnostic (no per-orbit split needed), so `byo-verdict-stub.ts` needs no
  equivalent change; only the triage-side split needs the fix below.
- Modify: `evals/src/stub-servers/serve.ts` (**corrected per fresh-review pass 2, BLOCKING
  finding 1** — the plan previously misattributed this change to
  `evals/src/stub-servers/local-triage-stub.ts`'s "single call site," but that file only *defines*
  `startLocalTriageStub(responses: Record<string, TriageFinding>, opts)`; it has no call site of
  its own. The real, and only, call site is `serve.ts:11` —
  `await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES, { port })`, reached when
  `STUB_KIND==='local'`. This file compiles into the `orbital-evals-stub:0.1.0` image
  (`evals/Dockerfile`'s `CMD ["node", "evals/dist/stub-servers/serve.js"]`) and is what
  `evals/src/incidents/model-stubs.yaml` actually deploys as the live `local-triage-stub` pod for
  every `kind`-cluster exit gate, including this plan's own Phase 5 gate.) Change the `local`
  branch from `await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES, { port })` to
  `await startLocalTriageStub({ ...LOCAL_TRIAGE_STUB_RESPONSES, ...NETWORK_TRIAGE_STUB_RESPONSES },
  { port })` — spread/merge both split maps into one combined object before passing to
  `startLocalTriageStub()`; its parameter type is already the generic
  `Record<string, TriageFinding>`, so no signature change is needed there. The `byo` branch (
  `await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES, { port })`) is untouched.
- Modify: `evals/scripts/phase4-exit-gate.sh` → **create** a new
  `evals/scripts/phase-network-orbit-exit-gate.sh`, copying the existing script's structure
  exactly, but planting `unrestricted-egress-networkpolicy.yaml` and
  `externally-exposed-service.yaml` alongside the existing 4 incidents (`crash-loop-new-image.yaml`,
  `privileged-pod-appeared.yaml`, `unusual-egress.yaml`, `cluster-admin-sa.yaml`, per fresh-review
  finding 4 — corrected from an earlier miscount of "3 existing") + `model-stubs.yaml` (no
  periodicity proof needed for this phase — Phase 4's own exit gate already proved the scheduler's
  periodicity; this phase only needs to prove the 2 new investigations produce real verdicts, so
  both new incidents CAN be planted before `helm install`, unlike Phase 4's deliberate
  crash-loop-after-install split).
- Create: `evals/src/exit-gate-network-orbit.integration.spec.ts` — mirrors
  `exit-gate-phase4.integration.spec.ts`'s structure: port-forward `orbital-server`, poll
  `/api/verdicts` until both new incidents' titles appear (using each fixture's
  `expectedWhatHappenedKeywords`), plus the same accept-line-4-style RBAC check re-run against the
  now-6-rule `role.yaml` (still zero write verbs; the separate `clusterrole.yaml` is unaffected —
  corrected per fresh-review finding 5).
- Modify: `evals/vitest.integration.config.ts` — add
  `'src/exit-gate-network-orbit.integration.spec.ts'` to `include`.
- Modify: `evals/vitest.config.ts` — confirm the existing `'src/*.integration.spec.ts'` exclude
  glob already covers the new top-level spec file (it does — same directory depth as the other 3;
  the memory-documented `**/`-prefix gotcha only matters if the new spec were nested in a
  subdirectory, which it is not). No change actually needed here — call this out explicitly in the
  commit message so a future reviewer doesn't assume it was missed.
- Modify: `evals/package.json` — add `@orbital/orbit-network: workspace:*` to `dependencies`.
- Optionally modify: `scripts/demo.sh` — add the 2 new incident YAMLs to Step 4's planting list and
  bump the expected verdict count from 3 to 5 (nice-to-have for the interactive demo; not required
  by any accept line, keep as a fast-follow if time allows within this phase).

**Steps:**
1. Author both incident YAMLs + fixtures + stub-response entries (steps mirror Phase 2's own
   fixture-authoring convention exactly — no new pattern).
2. Update `scorer.ts`'s type, `stub-responses.ts`'s split maps, and `serve.ts`'s merge (**not**
   `local-triage-stub.ts` — see the corrected Files list above).
3. Run the **existing** `evals` unit test suite (`pnpm --filter evals test`) — expect 100% green,
   proving the type-widening didn't regress Phase 2's own fixtures/tests.
4. Write `phase-network-orbit-exit-gate.sh` and `exit-gate-network-orbit.integration.spec.ts`.
5. Run `bash evals/scripts/phase-network-orbit-exit-gate.sh && pnpm --filter evals exec vitest run
   --config vitest.integration.config.ts -t "network orbit"` against a real, freshly-created `kind`
   cluster (same invocation shape as Phase 4's own `phase4-exit-gate.sh` + integration run).
   Expect PASS: both new verdicts appear within one scheduling interval, RBAC check shows zero
   write verbs.
6. `git add evals && git commit -m "feat(evals): 2 planted network-orbit incidents + live kind-
   cluster exit gate"`.

**Required checks:** `pnpm --filter evals typecheck && lint && test` (unit, non-cluster); the real
`bash evals/scripts/phase-network-orbit-exit-gate.sh && vitest run --config
vitest.integration.config.ts` against an actual `kind` cluster (mandatory per this workflow's
`VERIFICATION_RIGOR: critical_path` override — not optional, not replaced by unit specs alone).

**Checkpoint type:** `human_verify` — a human should watch the real `kind`-cluster run at least
once before accepting the exit gate, per this project's own repeated finding that "real
infrastructure integration runs reliably surface bugs that survive multiple plan reviews and unit
specs" (`.craftflow/state/project/patterns.md`). **Classification: HITL** for this reason only —
the mechanical steps themselves are AFK-suitable, but the exit-gate PASS itself should get a human
look before Phase 5 is called done, matching Phase 2/3/4's own precedent of a real, watched
cluster run as the final proof.

---

### Phase 6 — UI: two live orbit nodes (strategy: incremental)

> **Exit Criteria:** With both orbits emitting `orbit-status` events, `OrbitalView.tsx` renders
> TWO live nodes (Workloads, Network) with independent clear/finding states; `Identity`/`Posture`
> remain the only 2 permanently-dim "not built" nodes; the topbar reads "N orbit(s) watching"
> where N reflects how many orbits have reported at least once; the aggregate `hasFinding` boolean
> (driving the core-to-node flow line/glow and the orchestrator badge's finding/idle branch) is
> true whenever ANY live orbit has a finding, and the flow line renders per-orbit (targeting each
> orbit-with-a-finding's own node position), not only Workloads'.

**Files:**
- Modify: `packages/ui/src/screens/OrbitalView.tsx`:
  - Replace the singular `WORKLOADS_ORBIT_NAME` constant + `orbitStatus: OrbitStatus` state with a
    `LIVE_ORBIT_NAMES = ['Workloads', 'Network'] as const` array and an `orbitStatuses:
    Record<string, OrbitStatus>` state (keyed by `orbitName`), seeded with both names at
    `'clear'`/`'no open findings'` (mirrors the existing `CLEAR_ORBIT_STATUS` pattern, now one
    entry per live orbit).
  - `UNBUILT_ORBITS` shrinks to `['Identity', 'Posture'] as const` (2 entries, not 3).
  - The `orbit-status` SSE listener drops its `if (status.orbitName !== WORKLOADS_ORBIT_NAME)
    return;` filter and instead does `if (!LIVE_ORBIT_NAMES.includes(status.orbitName as any))
    return;` then `setOrbitStatuses(prev => ({ ...prev, [status.orbitName]: status }))`.
  - The single hardcoded `<g transform="translate(551 238)">` orbit-node becomes a small
    `renderLiveOrbitNode(orbitName: string, transform: string, status: OrbitStatus,
    clickableVerdict: Verdict | undefined)` helper (**signature corrected per fresh-review pass 2,
    advisory finding 3** — the per-orbit `OrbitStatus` must be an explicit parameter, not implicit:
    the real current node rendering at `OrbitalView.tsx` lines ~425-448 reads
    `orbitStatus.orbitName`/`orbitStatus.findingSummary` and branches `stroke`/`halo`/text color on
    a `hasFinding` derived from that status, so the helper cannot omit it or silently close over a
    module-level `orbitStatuses` map by name — passing it explicitly keeps the helper testable in
    isolation and keeps the call site's data flow visible) called twice: once for `'Workloads'` at
    the existing `translate(551 238)` position with `status: orbitStatuses['Workloads']`
    (unchanged pixel position — no visual regression for the existing orbit), once for `'Network'`
    at the position `UNBUILT_ORBITS` used to render it at (`translate(400 560)` — reuses the design
    canvas's own pre-existing layout slot for the Network node, now promoted from dim to live,
    rather than inventing a new position) with `status: orbitStatuses['Network']`. Inside the
    helper, the per-node `hasFinding` driving `stroke`/`halo`/text color is
    `status.status === 'has-finding'` (per-node, distinct from the module-level aggregate
    `hasFinding` used by the flow-line/orchestrator-badge logic below), and
    `status.orbitName`/`status.findingSummary` replace the current single-orbit
    `orbitStatus.orbitName`/`orbitStatus.findingSummary` reads at lines ~433/443/446.
  - `hasFinding`/`expandedVerdict`-selection logic: since 2 orbits can each have their own top
    verdict, the right-rail's `expandedVerdict` selection (currently the single most severe/newest
    open verdict across the whole feed) is **unchanged** — it already operates over the full
    `verdicts` array, not per-orbit, so this needs no change; only the two SVG nodes' own
    `hasFinding`/`onClick` need to read from `orbitStatuses['Workloads']`/`orbitStatuses['Network']`
    respectively (each still only navigates to *a* verdict touching that orbit, mirroring the
    existing single-node `onClick` behavior, scoped now per node).
  - Topbar "Shield active · 1 orbit watching" → "Shield active · N orbit(s) watching" where N =
    `Object.keys(orbitStatuses).length` (both orbits are always seeded at mount, so N is always 2
    once this ships — still written as a live count, not a hardcoded "2", so a future 3rd orbit
    needs no text change here).
  - Empty-state copy ("Identity, Network and Posture are not built yet...") becomes "Identity and
    Posture are not built yet...".
  - **Correction (fresh-review finding 3): the plan's `orbitStatus` → `orbitStatuses` map change
    left two aggregate-`hasFinding`-boolean call sites unaddressed. Both must be explicitly
    updated:**
    - The single module-level `const hasFinding = orbitStatus.status === 'has-finding';` (currently
      line 167) becomes `const hasFinding = Object.values(orbitStatuses).some((s) => s.status ===
      'has-finding');` — true if ANY live orbit currently has a finding. This aggregate is what
      drives the **orchestrator badge**'s finding/idle branch (currently lines 505-520: the
      `orchestratorHealth?.degraded ? ... : hasFinding ? <finding badge> : <idle badge>` ternary) —
      unchanged in shape, now correctly reflects "any orbit has a finding," not just Workloads'.
    - The core-to-node **flow line + glow** block (currently lines 412-417, `{hasFinding && (<g><line
      className="flow" x1="430" y1="322" x2="551" y2="238" .../><rect .../></g>)}`) is hardcoded to
      draw exactly one line, to the Workloads node's fixed position (`551 238`). This must become
      per-orbit: render one `<line className="flow" ...>` + glow `<rect>` pair for **each** live
      orbit whose own `orbitStatuses[name].status === 'has-finding'` — one to the Workloads node's
      position (`x2="551" y2="238"`, unchanged) when Workloads has a finding, and a second, new one
      to the Network node's position (`x2="400" y2="560"`, matching the node's own
      `translate(400 560)` from the "two live orbit nodes" change above) when Network has a finding.
      Concretely: replace the single conditional block with a small
      `LIVE_ORBIT_NAMES.map((name) => orbitStatuses[name].status === 'has-finding' && (<g
      key={name}><line className="flow" x1="430" y1="322" x2={FLOW_TARGETS[name].x}
      y2={FLOW_TARGETS[name].y} stroke="#ff8a5b" strokeWidth="1.2" opacity="0.9" /><rect
      x={FLOW_TARGETS[name].glowX} y={FLOW_TARGETS[name].glowY} width="18" height="18" rx="3"
      fill="#ff8a5b" filter="url(#ov-glow)" className="blink" /></g>))` render, where
      `FLOW_TARGETS` is a small per-orbit-name lookup table of the existing hardcoded coordinates
      (Workloads' `{x:551,y:238,glowX:424,glowY:326}` unchanged from today's values, Network's a new
      entry pointing at its own core-tile position). This is a small, additive extension of the
      existing per-node-position pattern already used for the live orbit nodes themselves — not a
      new visual system.
- Modify: `packages/ui/src/screens/OrbitalView.spec.tsx` — update existing assertions that reference
  `WORKLOADS_ORBIT_NAME`/the old single-node structure/the 3-item `UNBUILT_ORBITS` copy; add 3 new
  tests: (a) a `'Network'` `orbit-status` event updates only the Network node, leaving Workloads'
  state untouched; (b) both orbits' nodes render simultaneously with independent clear/finding
  visuals when both emit distinct statuses in the same test; (c) **(fresh-review finding 3)** when
  only the Network orbit has a finding (Workloads stays clear), both the aggregate `hasFinding`-
  driven orchestrator badge renders its "finding" variant AND exactly one flow line/glow renders,
  targeting the Network node's position, not the Workloads node's — proving the aggregate is a
  genuine "any orbit" OR, not still silently reading only Workloads' status.
  - **Correction (fresh-review pass 2, advisory finding 4): a third `WORKLOADS_ORBIT_NAME` call
    site was missed.** Line 660's collapsed-verdict-card fallback label —
    `{v.timeline[0]?.orbit ?? WORKLOADS_ORBIT_NAME}` — still references the constant. Since
    `WORKLOADS_ORBIT_NAME` is fully removed by this phase (replaced by `LIVE_ORBIT_NAMES`), this
    line fails to compile unless it is also updated. Fix: fall back to a generic string rather than
    a specific orbit name — `{v.timeline[0]?.orbit ?? 'Unknown orbit'}` (a verdict's `timeline[0]`
    is always populated in practice by `assembleAndAppendVerdict()`'s own contract, so this
    fallback is defensive-only, not a real code path in current usage; a generic string avoids
    implying "Workloads" is more likely than "Network" if it ever does trigger).
- No changes to: `packages/ui/src/api-client.ts`, `VerdictDetail.tsx` (verdict detail rendering is
  already orbit-agnostic — reads `timeline[].orbit` generically, confirmed by its own existing
  Phase-1-built rendering of arbitrary `Orbit` enum values).

**Steps (TDD):**
1. Add the 3 new test cases (including the fresh-review-finding-3 aggregate `hasFinding`/flow-line
   test) to `OrbitalView.spec.tsx` first → run → FAIL (current code only tracks one `orbitStatus`
   and only ever draws one flow line, to the Workloads position).
2. Refactor `orbitStatus` → `orbitStatuses` map, update the SSE listener, `UNBUILT_ORBITS`, the
   topbar copy, the empty-state copy, and extract/duplicate the orbit-node SVG block for the
   second live node.
3. Update the module-level `hasFinding` to the `Object.values(orbitStatuses).some(...)` aggregate
   and replace the single hardcoded flow-line/glow block with the per-orbit `FLOW_TARGETS`-driven
   render (fresh-review finding 3) — both call sites identified above.
4. Run the full existing `OrbitalView.spec.tsx` suite — fix any assertion that hardcoded the old
   single-node/3-unbuilt-orbit copy (expected, not a regression — these assertions must change to
   reflect the new, correct behavior).
5. Run `pnpm --filter @orbital/ui test` — expect 100% green.
6. `git add packages/ui && git commit -m "feat(ui): render Network as a second live orbit node"`.

**Required checks:** `pnpm --filter @orbital/ui typecheck && lint && test`. Manual visual check
(via `scripts/demo.sh` once Phase 5's fixtures exist, or a local `pnpm --filter @orbital/ui dev`
against a real running stack) that both nodes render at visually distinct, non-overlapping
positions — a screenshot-level check, not just unit-test green, since this is a hand-authored SVG
canvas with fixed pixel coordinates.

**Checkpoint type:** `human_verify` — a human should look at the rendered canvas at least once
(the coordinate reuse from `UNBUILT_ORBITS[1]`'s old position is a reasonable bet but SVG layout
correctness is best confirmed visually, not just by DOM-structure unit tests). **Classification:
HITL** for this reason.

---

## Phase Autonomy Classification

| Phase | Checkpoint Type | Classification | Reason |
|---|---|---|---|
| 1 — package scaffold + tools | none | AFK | Mechanical mirror of an already-proven, fully-tested pattern; no new design decision. |
| 2 — investigations | none | AFK | Same mirror pattern; investigation logic is fully specified by this plan's trigger conditions and test sub-cases. |
| 3 — orchestrator wiring | none | AFK | Additive-only per `OPEN-1`'s resolution; existing tests act as a regression backstop. |
| 4 — Helm RBAC | none | AFK | 6-line, mechanical Role diff; `helm lint`/`kubeconform` are objective pass/fail gates. |
| 5 — evals fixtures + live exit gate | human_verify | HITL | Real `kind`-cluster runs have repeatedly surfaced bugs unit specs/plan reviews miss (project precedent); a human should watch this phase's real cluster proof at least once. |
| 6 — UI | human_verify | HITL | Hand-authored SVG canvas with fixed pixel coordinates; layout correctness needs a visual look, not just DOM-structure assertions. |

---

## Critical-Path Verification Design

**Behavior contract:**
- `runNetworkInvestigation(kind, ctx)` always returns a `Verdict` that passes `VerdictSchema.parse`
  (never a partial/malformed object) or throws (never silently swallows a tool/model failure —
  mirrors `dispatchAndParse()`'s existing fail-loud contract).
- Every successful investigation calls `appendVerdict(ctx.store, verdict)` **exactly once** before
  returning (orbital/CLAUDE.md hard rule) — verified by a fake `store` spy in each investigation's
  own unit spec.
- `unrestricted-egress-networkpolicy` never reports a specific `pod`/`serviceAccount` in
  `affectedAsset` (its RBAC structurally cannot resolve one) — a schema-level omission, not a
  best-effort empty string.
- The write-verb denylist test (`registry-denylist.spec.ts`) must show **zero** violations across
  both new tool names, both before and after Phase 4's Role extension (RBAC verbs and TS tool
  names are two independently-checked layers — this plan verifies both).

**Edge-case catalog:**
1. Zero `NetworkPolicy` objects exist in the namespace at all → `list_network_policies` returns
   `{ networkPolicies: [] }` → investigation 1 must still flag "no egress restriction" (empty list
   is a valid trigger for condition (a), not an error).
2. A `NetworkPolicy` has `policyTypes: ['Ingress']` only (no `'Egress'`) → must NOT count toward
   "has a restrictive egress policy" (Ingress-only policies say nothing about egress).
3. A `NetworkPolicy` has `policyTypes: ['Egress']` and a non-empty `egress: [{ to: [{ podSelector:
   {...} }] }]` (a real, scoped peer) → must NOT flag (this is the genuinely-restrictive case).
4. A `Service` has `type: ClusterIP` (the K8s default) → must NOT flag (internal-only, not
   externally exposed).
5. A `Service` has no explicit `type` field at all (defaults to `ClusterIP` per the K8s API) → must
   NOT flag — the tool's own mapping must read `spec?.type` as optional and treat `undefined` the
   same as `'ClusterIP'`, not throw or misclassify.
6. `list_network_policies`/`list_services` return the shared `{error:'k8s-api-error',...}` shape on
   an RBAC-denied or API-server-unreachable call → `dispatchAndParse()` throws, the investigation
   never reaches `appendVerdict()`, and `run.ts`'s existing per-investigation try/catch (unchanged,
   Phase 3) converts this into an `Inconclusive` verdict with `reason: 'error'` — verified by
   Phase 3's own existing (unmodified) test coverage of that path, not a new test in this plan.
7. Two orbits ticking in the same process at overlapping times must not corrupt the shared
   `JsonlAuditStore`'s hash chain — `appendVerdict()`'s single-writer-lock contract (already proven
   in Phase 1/3) is the load-bearing guarantee here; this plan adds a second concurrent caller of
   an already-safe primitive, not new locking logic.

**Provable properties:**
- P1: For any `NetworkPolicy` list where every `Egress`-typed policy's every egress rule has a
  non-empty `to` with no `0.0.0.0/0` `ipBlock`, `unrestricted-egress-networkpolicy` never flags an
  incident (soundness of the "restrictive" classification).
- P2: For any `NetworkPolicy` list that is empty, or where no policy has `'Egress'` in
  `policyTypes`, or where at least one `Egress`-typed policy has an allow-all rule,
  `unrestricted-egress-networkpolicy` always flags an incident (completeness of the trigger
  conditions against the catalog above).
- P3: `externally-exposed-service` flags an incident if and only if at least one `Service`'s
  `spec.type` is exactly `'NodePort'` or `'LoadBalancer'` (never `'ClusterIP'`, `'ExternalName'`,
  or `undefined`).
- P4: Both investigations' fixed tool-call sequence depends only on `ctx.namespace` — never on any
  previously-fetched tool output (mirrors orbit-workloads' own Provable Property 3, re-verified
  here since it's a new codebase surface, not inherited).
- P5: Neither investigation's `TRIAGE_INSTRUCTION_PREAMBLE`/`VERDICT_INSTRUCTION_PREAMBLE`
  interpolates any cluster-derived value (pure constants) — re-verified per orbit, mirrors
  orbit-workloads' own Provable Property 2.

**Purity boundary map:**
- Pure, no I/O: the trigger-condition classifiers inside both investigation files (condition
  evaluation over already-fetched tool JSON), `dispatchAndParse()` (given its inputs), prompt
  builders, `TriageFindingSchema`/`VerdictSchema` validation.
- I/O boundary: `list-network-policies.ts`/`list-services.ts` (real `@kubernetes/client-node`
  calls), `ctx.triageClient.chat()`/`ctx.verdictClient.chat()` (real LLM calls),
  `appendVerdict()` (real file I/O via `JsonlAuditStore`).
- This mirrors orbit-workloads' own purity boundary exactly — no new boundary shape introduced.

**Verification strategy:** unit specs per tool/investigation/prompt/schema (Phases 1-2, Level 2);
`main.spec.ts`'s regression-backstop full-suite run (Phase 3, Level 2); `helm lint`/`kubeconform`
(Phase 4, Level 1-2); a real, watched `kind`-cluster exit gate proving both new investigations
produce real verdicts and RBAC stays write-verb-free (Phase 5, Level 4 — mandatory per this
workflow's `VERIFICATION_RIGOR: critical_path` override, not replaceable by unit specs alone);
manual visual confirmation of the 2-node SVG canvas (Phase 6, Level 4).

---

## Live Verification Strategy

- **Harness manifest:** `evals/scripts/phase-network-orbit-exit-gate.sh` (new, Phase 5) — same
  shape as the existing `evals/scripts/phase4-exit-gate.sh`.
- **Setup:** `kind create cluster --name orbital` (reused if already present, matching
  `phase4-exit-gate.sh`'s own idempotent check) → build/load the 2 existing Docker images (no new
  image — orbit-network ships inside the same `orbital-orchestrator-server` image per `OPEN-1`) →
  plant `evals/src/fixtures/namespace.yaml` + all 6 incident YAMLs (4 existing —
  `crash-loop-new-image.yaml`, `privileged-pod-appeared.yaml`, `unusual-egress.yaml`,
  `cluster-admin-sa.yaml` — + 2 new, corrected per fresh-review finding 4) + `model-stubs.yaml` →
  `helm upgrade --install orbital charts/orbital -f <generated values>`.
- **Reset:** re-running the script against an already-existing `orbital` `kind` cluster reuses it
  (matches existing convention); a full reset is `kind delete cluster --name orbital` (the
  integration spec's own `afterAll`, unchanged from Phase 4's pattern).
- **Seed:** the 6 incident YAMLs (4 existing + 2 new, per fresh-review finding 4) +
  `model-stubs.yaml`, applied via `kubectl apply` before `helm install` (all 6 can be planted
  pre-install for this phase — no periodicity proof needed here, that was Phase 4's own accept line
  and is not re-tested).
- **Health:** `kubectl wait --for=condition=Available deployment/{local-triage-stub,byo-verdict-
  stub,orchestrator} ...` (existing convention, unchanged).
- **First-party boundary:** everything under `charts/orbital`, `packages/*`, `evals/*` is
  first-party and exercised for real; `kind`'s own control plane and the stub LLM servers
  (`evals/src/stub-servers/*`) are the only non-first-party-behavior standing in for a real BYO
  model endpoint — same boundary Phase 2-4 already accepted.
- **Named proof scenarios:**
  - *Given* a `NetworkPolicy` in `orbital-evals` with an allow-all egress rule and the
    `orbital.dev/incident-id: unrestricted-egress-networkpolicy` label, *when* the orchestrator's
    network-orbit scheduler tick runs, *then* `/api/verdicts` contains a verdict whose
    `whatHappened` mentions the overly-permissive policy and whose `evidence[].source` contains
    `'NetworkPolicy'`.
  - *Given* a `NodePort` `Service` in `orbital-evals` labeled
    `orbital.dev/incident-id: externally-exposed-service`, *when* the same tick runs, *then*
    `/api/verdicts` contains a verdict whose `affectedAsset.owner` matches the Service's name and
    whose `evidence[].source` contains `'Service'`.
  - *Given* the now-6-rule `orbit-workloads` `Role` (`role.yaml`, corrected per fresh-review
    finding 5 — the separate `clusterrole.yaml` `ClusterRole` resource is unaffected and keeps its
    own existing 1 rule), *when* `kubectl auth can-i --list
    --as=system:serviceaccount:orbital:orbit-workloads -n orbital-evals` runs, *then* no line
    contains a write verb (`create`/`update`/`patch`/`delete`/`deletecollection`), matching
    `exit-gate-phase4.integration.spec.ts`'s existing check re-run against the wider rule set.
- **Stress profile:** not applicable — this orbit has no load/concurrency requirement beyond
  Phase 3's existing single-tick-per-interval scheduling, already covered by edge-case 7 above.

---

## Acceptance Checks
- `pnpm --filter @orbital/orbit-network install && typecheck && lint && test` — all green
  (Phase 1-2).
- `pnpm --filter @orbital/orchestrator typecheck && lint && test` — all green, **zero** existing
  test assertions changed except the new `main.spec.ts`/`orbit-registry.spec.ts` additions
  (Phase 3).
- `helm lint charts/orbital` → `0 chart(s) failed`; `helm template ... | kubeconform -strict
  -summary` → exits 0 (Phase 4).
- `bash evals/scripts/phase-network-orbit-exit-gate.sh && pnpm --filter evals exec vitest run
  --config vitest.integration.config.ts` against a real `kind` cluster → both new verdicts found,
  RBAC check clean (Phase 5, mandatory per `VERIFICATION_RIGOR: critical_path`).
- `pnpm --filter @orbital/ui typecheck && lint && test` — all green; manual visual check of the
  2-live-node canvas (Phase 6).
- Full-repo `pnpm typecheck && pnpm lint && pnpm test` and `pnpm audit --audit-level=high` — all
  green, matching every prior phase's own final gate.

## Risks And Mitigations

| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| `OPEN-1`'s resolved Option C narrows per-orbit RBAC blast-radius (shared `ServiceAccount`/`Role` across both orbits) — a bug in orbit-network's tool code could theoretically read orbit-workloads' resources too | 2 | 2 | 4 | Both orbits' RBAC stays 100% read-only (`get`/`list`/`watch` only, no orbit-specific write path exists to abuse); the write-verb denylist test (`registry-denylist.spec.ts`) enumerates every tool name against the denylist regardless of orbit boundary. This is an accepted, explicitly-evaluated cost of Option C (see "Open Decisions"), not an open question — reversible later via a genuinely separate pod/ServiceAccount without touching the already-established `packages/orbit-network` TS package boundary. |
| Two independent `setInterval` scheduler loops in one process drift/race on the shared heartbeat file or `JsonlAuditStore` | 2 | 3 | 6 | `touchHeartbeat()` is a pure mtime bump (order-independent); `appendVerdict()`'s existing single-writer lock (proven in Phase 1/3) already serializes concurrent writers — verified by re-reading both, not newly introduced. |
| The `NetworkPolicy` "overly broad egress" heuristic (empty `to` or `0.0.0.0/0`) misses a real-world equivalent case (e.g. an `ipBlock` with a huge but non-`/0` CIDR) | 2 | 2 | 4 | Explicitly out of scope for v1.1 — documented as a known heuristic limitation in the investigation file's own doc comment, matching `unusual-egress-from-events`'s own precedent of a documented "crude heuristic, not exhaustive" scope note. |
| `evals/src/scorer.ts`'s type widening (`InvestigationKind \| NetworkInvestigationKind`) silently breaks a workloads-only fixture's type inference | 2 | 3 | 6 | Phase 5 Step 3 runs the full existing `evals` test suite immediately after the widening, before writing any new network-orbit-specific code — a regression here is caught same-step, not discovered later. |
| UI's reused SVG coordinate slot (`translate(400 560)`, formerly `UNBUILT_ORBITS[1]`'s position) visually collides with the topbar/orchestrator-badge once live (dim nodes render smaller/differently than live nodes) | 2 | 2 | 4 | Phase 6's own exit criteria include a manual visual check specifically because of this; not treated as "typecheck passes, done." |
| Live `kind`-cluster exit gate flakes on timing (model-stub port-forward jitter, pod startup) | 2 | 2 | 4 | Reuses `phase4-exit-gate.sh`'s already-proven generous timeouts/polling pattern verbatim, not a new timing model. |

## Summary
- Plan saved: `docs/plans/2026-09-10-network-orbit-plan.md`
- Phases: 6
- Risks identified: 5
- Key decisions: reuse (`assembleAndAppendVerdict` et al. duplicated, not moved to `core`), fan-out
  wiring (two independent `runInitialAndSchedule()` calls, `run.ts`/`scheduler.ts` untouched),
  investigation scope (namespace-level `NetworkPolicy` posture, no pod correlation — RBAC-forced),
  and the one open item, `OPEN-1` (RBAC isolation model — recommended: same pod/process/
  ServiceAccount, extended Role).

## Recommended Skills for BUILD (SKILL_HINTS for Router)
- None beyond craftflow's own internal skills — this is a plain TypeScript/Helm/K8s task with no
  frontend-framework-specific or MongoDB-specific surface (the one UI phase is a hand-authored SVG
  component, not a React-pattern-heavy screen; `frontend-patterns`/`architecture-patterns` may
  still be useful if the router judges Phase 6 warrants it, but nothing in `CLAUDE.md`'s
  Complementary Skills table specifically matches this task).

## Confidence Score: 72/100
- Context references included with exact file:line-equivalent specificity for every new file
  (+25).
- All edge cases documented (+18 — the `NetworkPolicy` heuristic edge cases are thorough; the
  live-cluster timing edge cases rely on an already-proven pattern rather than new analysis).
- Test commands specific and mirrored from already-passing precedent (+18).
- Risk mitigations defined for all 5 identified risks (+18).
- File paths exact throughout (+13).
- **Held at 72, not higher** — corrected reasoning (fresh-review pass 2, advisory finding 2):
  `OPEN-1` is resolved (Option C, user-approved 2026-09-10) and no longer holds the score down.
  What still keeps this below 90 is that the plan's core structural claims — two independent
  `runInitialAndSchedule()` loops safely sharing one process/heartbeat/`JsonlAuditStore`, and
  Option C's in-process RBAC-sharing model — are proven only by direct source reading (`run.ts`,
  `scheduler.ts`, `jsonl-store.ts` read in full), not yet by a real, live two-orbit run. Phase 5's
  actual `kind`-cluster exit gate (both orbits producing verdicts, RBAC checked live end-to-end) is
  the first real-world proof this plan has not yet executed.

**Key Assumptions:**
- `OPEN-1` will be resolved as Option C (recommended) — if not, Phases 3-4 need a real re-plan.
- Two independent `setInterval` loops sharing one `JsonlAuditStore`/heartbeat file in one process
  is safe by construction (inferred from reading `run.ts`/`scheduler.ts`/`jsonl-store.ts` in full,
  not yet exercised by a real two-orbit integration run until Phase 3/5 actually build it).

## Findings
- `packages/core`'s `OrbitSchema` and `AffectedAssetSchema` were both already built forward-
  looking enough (in Phase 1) to need zero schema changes for this second orbit — confirms the
  memory pattern "check whether X already exists but is simply unwired" applies again here.
- `packages/server`'s `deriveOrbitStatus()` is genuinely orbit-agnostic already; only the UI has a
  hardcoded single-orbit assumption. The design doc's "no code change expected" claim was half
  right (server) and half wrong (UI) — worth flagging since the design doc explicitly said "confirm
  this during planning rather than assuming," and confirming it surfaced a real, material gap.

## Task Status
- Follow-up tasks created: None (router creates BUILD-phase tasks after `OPEN-1` is resolved and
  the plan is approved).
- `TaskUpdate` was **not called** — `capabilities.task_tools_available=false`, Task ID is the
  literal `'n/a — task-tool fallback active (capabilities.task_tools_available=false)'` placeholder
  per this workflow's own scaffold. Per this agent's contract, no attempt was made to write
  directly to the workflow artifact JSON, `events.jsonl`, or any `.craftflow/state/*.md` memory
  file, and no verifier/task-tool role was self-reported on this agent's behalf. Stating plainly:
  `TaskUpdate` was unavailable this turn; the router owns recovery from this state.

### Router Contract (MACHINE-READABLE)
```yaml
STATUS: PLAN_CREATED
SUMMARY: "Second re-plan pass (bounded 3rd fix cycle, user-approved beyond the normal 2-pass budget): fixed all 4 findings from fresh-review pass 2 (1 blocking — Phase 5 was pointed at the wrong stub-server call site, corrected from local-triage-stub.ts to the real serve.ts entrypoint; 3 advisory — stale 'OPEN-1 unresolved' framing purged from 4 sections, Phase 6's renderLiveOrbitNode signature now explicitly carries OrbitStatus, and a third missed WORKLOADS_ORBIT_NAME call site at OrbitalView.tsx:660 is now in Phase 6's Files list). OPEN-1 remains resolved as Option C throughout, not re-litigated."
PLAN_MODE: execution_plan
VERIFICATION_RIGOR: critical_path
CONFIDENCE: 72
PLAN_FILE: "docs/plans/2026-09-10-network-orbit-plan.md"
LIVING_SPEC_IMPACTED: null
PHASES: 6
RISKS_IDENTIFIED: 5
SCENARIOS:
  - name: "Overly-broad egress NetworkPolicy produces a real verdict"
    given: "A NetworkPolicy in orbital-evals has policyTypes:[Egress] and an allow-all egress rule, labeled orbital.dev/incident-id: unrestricted-egress-networkpolicy"
    when: "The orchestrator's network-orbit scheduler tick runs against a real kind cluster"
    then: "/api/verdicts contains a verdict whose whatHappened mentions the overly-permissive policy and whose evidence[].source contains 'NetworkPolicy'"
  - name: "Externally-exposed Service produces a real verdict"
    given: "A NodePort Service in orbital-evals labeled orbital.dev/incident-id: externally-exposed-service"
    when: "The same scheduler tick runs"
    then: "/api/verdicts contains a verdict whose affectedAsset.owner matches the Service's name and whose evidence[].source contains 'Service'"
  - name: "RBAC stays write-verb-free after the Role extension"
    given: "The orbit-workloads Role gains 2 new read-only rules (networkpolicies, services)"
    when: "kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads -n orbital-evals runs"
    then: "No line contains a write verb (create/update/patch/delete/deletecollection)"
  - name: "Second orbit's fan-out is genuinely additive"
    given: "packages/orchestrator's run.ts and scheduler.ts are unmodified"
    when: "main.ts calls runInitialAndSchedule() a second time with a network-orbit RunConfig"
    then: "All ~15 pre-existing single-orbit tests in main.spec.ts/scheduler.spec.ts/run.spec.ts still pass unchanged, and both orbits' scheduler loops tick independently in the same process"
  - name: "UI renders both orbits live"
    given: "Both orbits have emitted at least one orbit-status SSE event"
    when: "OrbitalView.tsx renders"
    then: "Two live orbit nodes (Workloads, Network) render with independent clear/finding states, and only Identity/Posture remain dim 'not built' nodes"
ASSUMPTIONS:
  - "OPEN-1 will be resolved as Option C (same pod/process, same ServiceAccount, extended Role) — the plan's entire Phase 3/4 content assumes this"
  - "Two independent setInterval scheduler loops sharing one JsonlAuditStore/heartbeat file in one process is safe by construction, per direct reading of run.ts/scheduler.ts/jsonl-store.ts"
DECISIONS:
  - "Duplicate (not move to packages/core): assembleAndAppendVerdict, generateVerdictId, dispatchAndParse, TriageFindingSchema, buildTriagePrompt/buildVerdictPrompt, createTriageClient — near-identical per-orbit copies, per the design doc's own explicit YAGNI-for-a-second-orbit stance"
  - "findSubjectPod is not duplicated — orbit-network's RBAC never includes pods, so it has no pod object to resolve a subject against"
  - "Orchestrator fan-out: two independent runInitialAndSchedule() calls in main.ts, zero changes to run.ts/scheduler.ts — additive, not a rewrite of Phase 3's fan-out logic"
  - "Investigation 1 (unrestricted-egress-networkpolicy) reports affectedAsset={namespace} only, never a specific pod — a direct, honest consequence of RBAC scoped to only networkpolicies/services"
  - "OPEN-1 resolved by user (2026-09-10) as Option C (same pod/process, same ServiceAccount, extended Role) — router presented all 3 options via AskUserQuestion, user picked the recommended option; no plan rework needed"
OPEN_DECISIONS: []
DIFFERENCES_FROM_AGREEMENT:
  - "Design doc assumed 'existing fan-out/correlation/delivery logic is unchanged... already designed for N orbits' — the real RunConfig/triggerRun() are single-orbit-shaped; this plan keeps run.ts/scheduler.ts fully untouched by calling runInitialAndSchedule() a second time from main.ts instead."
  - "Design doc assumed 'packages/ui: no code change expected... it flips automatically' — OrbitalView.tsx is genuinely hardcoded to exactly one live orbit; Phase 6 is a real, scoped UI change, not a no-op verification."
  - "Design doc assumed a second, per-orbit Helm Deployment 'matching the existing orbit-workloads Deployment's shape' — the real chart has exactly one Deployment/ServiceAccount/emptyDir for the only orbit that exists today; this plan's Phase 4 extends the existing Role in place instead of adding a new Deployment, per OPEN-1's resolved Option C (user-approved 2026-09-10)."
RECOMMENDED_DEFAULTS:
  - "OPEN-1 -> Option C (same pod/process, same ServiceAccount, extended Role): smallest, genuinely-additive, zero-new-infrastructure path that keeps the whole plan buildable and provable within the stated 'same accept template as Phase 2' scope; reversible later without touching the already-established packages/orbit-network TS package boundary."
PLANNING_REVIEW_STATUS: revised_after_review
PLANNING_REVIEW_RUNS: 2
ALTERNATIVES:
  - "Option A: separate Deployment + RWX-capable shared PVC for the evidence log"
  - "Option B: separate Deployment + independent local evidence log + new cross-pod HTTP aggregation layer in packages/server"
DRAWBACKS:
  - "Option A requires installing a new RWX-capable StorageClass provisioner on kind (not available by default), a genuinely new cluster prerequisite this orbit's design doc explicitly tried to avoid"
  - "Option B requires a new internal Service, a second read-serving process, and a new merge layer in VerdictStoreService — real new architecture, larger than 'additive', slower to prove within this ask's scope"
PROVABLE_PROPERTIES:
  - "P1: For any NetworkPolicy list where every Egress-typed policy's every egress rule has a non-empty `to` with no 0.0.0.0/0 ipBlock, unrestricted-egress-networkpolicy never flags an incident"
  - "P2: For any NetworkPolicy list that is empty, has no Egress-typed policy, or has an Egress-typed policy with an allow-all rule, unrestricted-egress-networkpolicy always flags an incident"
  - "P3: externally-exposed-service flags an incident if and only if at least one Service's spec.type is exactly NodePort or LoadBalancer"
  - "P4: Both investigations' fixed tool-call sequence depends only on ctx.namespace, never on any previously-fetched tool output"
  - "P5: Neither investigation's instruction preamble interpolates any cluster-derived value"
BLOCKING: false
NEXT_ACTION: "review"
REMEDIATION_NEEDED: false
REQUIRES_REMEDIATION: false
REMEDIATION_REASON: null
GATE_PASSED: true
USER_INPUT_NEEDED: []
MEMORY_NOTES:
  learnings:
    - text: "packages/orchestrator's RunConfig/triggerRun() are single-orbit-shaped (namespace/registry/triageClient/verdictClient/store all singular, orbit?: OrbitLike singular) despite the Network-orbit design doc assuming the fan-out was 'already designed for N orbits' — a second orbit is wired additively via a second runInitialAndSchedule() call from main.ts, not by extending triggerRun() itself."
      confidence: 0.95
    - text: "packages/ui/src/screens/OrbitalView.tsx is genuinely hardcoded to exactly one live orbit (WORKLOADS_ORBIT_NAME, singular orbitStatus state, UNBUILT_ORBITS includes 'Network') — any future second real orbit needs an explicit OrbitalView.tsx change (map-ify orbitStatus, move the orbit out of UNBUILT_ORBITS), it does not 'flip live automatically' as design docs have assumed twice now."
      confidence: 0.95
    - text: "charts/orbital has exactly ONE Deployment (orchestrator, 2 containers) with ONE pod-level ServiceAccount and ONE shared emptyDir evidence log — plan_v1.md's own 'one ServiceAccount per orbit' line and 'orchestrator + orbit-workloads Deployments' phrasing were never literally built this way, since Phase 4 only ever had one orbit to serve. A second orbit's RBAC-isolation model is a genuinely open architectural question, not a mechanical Helm addition — surfaced as OPEN-1."
      confidence: 0.9
    - text: "packages/core's OrbitSchema already includes 'Network' and AffectedAssetSchema already has a free-string 'owner' field — both built forward-looking in Phase 1 with zero callers until now, matching this project's repeated 'built but unused' pattern."
      confidence: 0.9
    - text: "packages/server's deriveOrbitStatus() is already orbit-name-generic (iterates touchedOrbits from timeline[].orbit) — confirms the server side of 'N orbits' was built correctly the first time; only the UI side had the hardcoded single-orbit assumption."
      confidence: 0.9
    - text: "evals/src/incidents/ has exactly 4 existing incident YAMLs (crash-loop-new-image, privileged-pod-appeared, unusual-egress, cluster-admin-sa) plus a separate model-stubs.yaml (not an incident) — verify incident counts by listing the directory directly, not by inference from earlier phase summaries."
      confidence: 0.95
    - text: "charts/orbital/templates/role.yaml and clusterrole.yaml are two separate RBAC resource kinds (Role vs ClusterRole) that must never be summed into one combined rule count — role.yaml has 4 rule blocks today (+2 new per this plan = 6), clusterrole.yaml has its own separate 1 rule block, unaffected by this plan."
      confidence: 0.95
    - text: "Dockerfile's deps build stage enumerates each workspace package's package.json individually with no blanket COPY packages/ — any plan phase that adds a new workspace package as a real dependency of an already-Dockerfile-copied package must add its own explicit COPY line in the same phase, or pnpm install --frozen-lockfile breaks in the image build."
      confidence: 0.95
    - text: "evals/src/stub-servers/local-triage-stub.ts only DEFINES startLocalTriageStub(responses, opts) — it has no call site of its own. The real, only call site is evals/src/stub-servers/serve.ts:11 (STUB_KIND==='local' branch), which is what compiles into the orbital-evals-stub image (evals/Dockerfile CMD) and is what model-stubs.yaml deploys as the live stub pod for every kind-cluster exit gate. Any future plan that needs to change which stub-response map(s) feed the local-triage stub must target serve.ts, not local-triage-stub.ts."
      confidence: 0.95
  patterns:
    - text: "When a design doc assumes an existing subsystem is 'already generalized for N of something,' verify by reading the actual source (not the design doc's own framing) before writing phase content against that assumption — this planning pass found the assumption held for the server (deriveOrbitStatus) but not for the orchestrator fan-out or the UI, in the same design doc."
      confidence: 0.9
    - text: "For a K8s-native investigation whose RBAC is scoped to exactly the 1-2 resource types it needs (not pods/deployments/events), the investigation's affectedAsset must honestly reflect what its own tools can actually resolve (namespace-level, not pod-level) — do not assume pod-level correlation (findSubjectPod-style) generalizes to every future orbit."
      confidence: 0.85
  verification: []
  deferred:
    - "scripts/demo.sh's optional update (planting the 2 new network-orbit incidents, bumping the expected verdict count from 3 to 5) — nice-to-have for the interactive demo, not required by any accept line; noted as a fast-follow in Phase 5's file list."
    - "OPEN-1 resolved as Option C by explicit user decision (2026-09-10) — Options A/B (separate-pod RBAC isolation) are no longer under consideration for this plan."
    - "docs/plans/2026-09-10-network-orbit-design.md still describes a per-orbit Deployment in its Architecture/Success-Criteria sections, contradicting OPEN-1's resolved Option C — router-owned reconciliation, not fixed in this plan file per explicit re-plan instructions."
    - "Fresh-review pass 2's bounded 3rd fix cycle (user-approved beyond the normal 2-pass budget) is complete: 1 blocking (Phase 5 stub-server call-site misattribution) + 3 advisory (stale OPEN-1 framing in 4 sections, Phase 6 helper signature, missed WORKLOADS_ORBIT_NAME call site) all fixed in place. No further review cycles are scoped by this task."
retractions: []
```
