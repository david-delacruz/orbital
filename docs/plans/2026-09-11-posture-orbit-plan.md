# Posture Orbit Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task using TDD.
> **Design:** `docs/plans/2026-09-11-posture-orbit-design.md` (approved, user-reviewed — the
> 2-investigation set, the standalone-package decision, and `OPEN-1` Option C precedent are ALL
> binding, not re-litigated here).
> **Structural template:** `docs/plans/2026-09-10-identity-orbit-plan.md` (read fresh for this
> plan, plus the ACTUAL built `packages/orbit-identity`/`packages/orbit-network` source — some
> details evolved during Identity's own REM-FIX cycles beyond what that plan's prose says, e.g.
> `cross-namespace-role-binding.ts`'s real correlation key is `roleBindingName`, not the
> `incidentId`-label filter its own plan text describes).

**Goal:** Ship `packages/orbit-posture`, Orbital's FOURTH and LAST v1.1 orbit — two
configuration-drift investigations (`orphaned-powerful-serviceaccount`,
`missing-default-deny-networkpolicy`) — wired into the orchestrator (now fanning out to 4
orbits), Helm chart (verified to need zero new rules), and control-room UI (now zero unbuilt
orbits remain), proven against a real `kind` cluster with 1 new planted incident + 1
absence-of-object incident, per `plan_v1.md` line 68's "same accept template as Phase 2."

**Architecture:** A new standalone package mirrors `packages/orbit-identity`'s shape exactly (own
`TrustedToolRegistry`, own investigations, own `schedule.ts`/`run-investigation.ts`), running in
the same `orchestrator` container/process as the other three orbits per `OPEN-1`'s already-
resolved Option C (a fourth `runInitialAndSchedule()` call in `main.ts`). Unlike every prior
orbit, this one needed a genuine engineering resolution (not a simple mirror) for two reasons
found during planning: (1) its tool set is **5, not 6** — `orphaned-powerful-serviceaccount`'s
scope is deliberately narrowed to namespaced-RoleBinding-granted access only (a documented,
crude-heuristic limitation), which both keeps the tool count minimal AND is what makes the eval
stub's disambiguation solvable at all; (2) `missing-default-deny-networkpolicy`'s trigger
condition (zero `NetworkPolicy` objects) has **no K8s object to plant an
`orbital.dev/incident-id` label on** — the first investigation in this project whose own
absence-of-evidence IS the finding — requiring a small, explicit extension to
`evals/src/stub-servers/local-triage-stub.ts`'s existing disambiguation mechanism (detailed in
Durable Decision 8).

**Tech Stack:** TypeScript, Node 22, pnpm workspaces, vitest, tsup, zod,
`@kubernetes/client-node` (already pinned `^2.0.0`, no new dependency — confirmed
`RbacAuthorizationV1Api.listNamespacedRole`/`listClusterRole` and
`NetworkingV1Api.listNamespacedNetworkPolicy` all already used by existing packages),
`@orbital/core` (`ToolRegistry`, `TrustedToolRegistry`, `containsWriteVerb`, `appendVerdict`,
`createModelRouter`, `OrbitSchema` already includes `'Posture'`, `AffectedAssetSchema` already
has `namespace`/`serviceAccount` — no schema change needed).

**Prerequisites:** Phases 0-5 (`packages/core`) and the Workloads + Network + Identity orbit
builds all complete and merged (confirmed by direct inspection — see Codebase Reality Check).
`kind`, `helm`, `kubeconform`, `docker`, `kubectl` on PATH.

**Durable Decisions:**
1. Investigation kinds (fixed literals): `'orphaned-powerful-serviceaccount'`,
   `'missing-default-deny-networkpolicy'`.
2. Tool set — **5 tools, not 6** (task hint's own "likely 6" guess is corrected by direct
   requirement analysis, not assumed — see Plan-vs-Code Gaps row 1): `list_pods`,
   `list_role_bindings`, `list_roles`, `list_cluster_roles` (own instances, mirroring
   `orbit-identity`'s tool shape, for `orphaned-powerful-serviceaccount`), `list_network_policies`
   (own instance, mirroring `orbit-network`'s tool shape, for
   `missing-default-deny-networkpolicy`). **`list_cluster_role_bindings` is deliberately NOT
   included** — `orphaned-powerful-serviceaccount` is scoped to namespaced-RoleBinding-granted
   access only, a documented heuristic limitation (matching this codebase's established
   "crude heuristic, not exhaustive" precedent, e.g. `unrestricted-egress-networkpolicy`'s own
   apiGroups-wildcard limitation) that ALSO happens to be required for the eval stub's
   disambiguation to be solvable at all (Durable Decision 8; a ServiceAccount granted excessive
   permission ONLY via a cluster-scoped `ClusterRoleBinding`, with zero pods and zero namespaced
   `RoleBinding`s, will not be flagged by this investigation — deferred, not attempted this
   round).
3. Reuse decision (duplicate, not move to `packages/core`, matching the twice-reaffirmed YAGNI
   stance): `assembleAndAppendVerdict`, `generateVerdictId`, `dispatchAndParse`,
   `TriageFindingSchema`/`buildTriagePrompt`/`buildVerdictPrompt`, `createTriageClient`,
   `findSubjectPod` all get near-identical copies in `packages/orbit-posture`.
4. `AffectedAsset` (no schema change): `orphaned-powerful-serviceaccount` reports `{ namespace,
   serviceAccount }` (no `pod` field — by definition there is none); `missing-default-deny-
   networkpolicy` reports `{ namespace }` only.
5. `OPEN-1` Option C precedent (binding, not re-litigated): `orbit-posture` runs as a **fourth**
   `runInitialAndSchedule()` call inside `packages/orchestrator/src/main.ts`, sharing the same
   `orbit-workloads`-named `ServiceAccount`. **`role.yaml`/`clusterrole.yaml` need ZERO new
   rules** (verified fresh — see Plan-vs-Code Gaps row 2, a stronger finding than the design
   doc's own "verify what's genuinely new" framing anticipated). No new Deployment/
   ServiceAccount/PVC.
6. Orchestrator 4-orbit generalization style (resolved, not an open fork, continuing the
   established named-field pattern): `startOrbits`/`exitIfAllOrbitsFailed`/`stopSchedulers` each
   gain a 4th named parameter (`posturePromise`/`postureHandle`), not a generic array/N-orbit
   refactor — consistent with the design doc's own explicit "still YAGNI at four orbits, no
   generic multi-orbit framework/base-class extraction" out-of-scope call.
7. The Identity build's own silent-failure-hunter found 2 accumulated stale comments in
   `main.ts` (still describing 2 orbits after the file was generalized to 3) and explicitly
   deferred fixing them as non-blocking documentation debt. **This plan fixes both now** (per the
   task's own recommendation: leaving them for a hypothetical 5th orbit would compound the
   drift) — see Phase 3, Plan-vs-Code Gaps row 3.
8. **`local-triage-stub.ts`'s disambiguation mechanism gains two small, explicit extensions**
   (detailed fully in the Investigation Semantics section and Phase 5): (a) `KeyRule.present`
   widens from `string` to `string | string[]` so `excessive-permission-binding`'s rule can
   require BOTH `roles` AND `clusterRoleBindings` present (needed now that
   `orphaned-powerful-serviceaccount` ALSO produces a top-level `roles` key); (b) a new
   `EmptyResultRule` (`{ emptyOf: string; ownerPreambleSubstring: string }`) and a new
   zero-candidate fallback path in `selectIncidentId()`, needed because
   `missing-default-deny-networkpolicy` has no K8s object to attach a correlation label to at
   all. **`ownerPreambleSubstring` (fresh-review pass 1 fix, closing a BLOCKING finding):** two
   different orbits can independently produce byte-identical empty `clusterData`
   (`{networkPolicies: []}` — both `missing-default-deny-networkpolicy` (Posture) and
   `unrestricted-egress-networkpolicy` (Network) call only `list_network_policies`), so
   `emptyOf` alone is not a sufficient disambiguator once all 4 orbits run concurrently in one
   process against one shared stub endpoint (`OPEN-1` Option C). The fallback now ALSO requires
   the request's own fixed, cluster-data-independent system-message preamble
   (`buildTriagePrompt()`'s own per-orbit `'You are the {orbit}-orbit triage model...'` constant,
   Provable Property 3) to contain a substring unique to the OWNING orbit before matching — see
   Investigation Semantics' new "Cross-Orbit Empty-Result Collision" subsection for the full
   both-directions trace, and Fresh Review Resolution below.

---

## Codebase Reality Check

**Verified files/surfaces (all read in full before writing this plan):**
- `packages/orchestrator/src/main.ts` — **read fresh, in full (366 lines).** Confirmed it is
  ALREADY generalized to 3 named orbit handles (`workloadsHandle`/`networkHandle`/
  `identityHandle`) throughout `startOrbits()`, `exitIfAllOrbitsFailed()` (already renamed from
  `exitIfBothOrbitsFailed`), and `stopSchedulers()` — this build extends each to a 4th named
  parameter (`posturePromise`/`postureHandle`). Confirmed the cost-cap log message (line 152) IS
  already `` `${3 * sharedRunConfigFields.maxUsdPerRun} USD worst-case combined across 3 active
  orbits` `` — needs `3` → `4` in both places. Confirmed the **2 stale comments** the task asked
  about, both still present exactly as described:
  - Lines ~143-148 (the comment directly ABOVE the cost-cap log line): still says
    `"real worst-case combined spend per interval window is up to 2x a single orbit's cap once a
    second orbit is active"` — stale since the code below it already says `3 *`/`3 active
    orbits`. This plan updates the comment text to `4x`/`4 active orbits` in the same edit that
    bumps the code to `4 *`.
  - Lines ~224-231 (the JSDoc for `runInitialAndSchedule`'s `sweepState` parameter): still says
    `"main() below passes ONE shared sweepState into both of its runInitialAndSchedule() calls so
    the two orbit loops throttle their retention sweep together"` — stale since `main()` now
    makes 3 (soon 4) calls, not 2. Updated to `"all of its runInitialAndSchedule() calls"`/`"all
    four orbit loops"`.
  Also confirmed `exitIfAllOrbitsFailed()`'s own docstring says `"this check fires only when ALL
  THREE handles are undefined (a 2-of-3 failure must NOT exit)"` — this is NOT one of the 2
  deferred stale comments (it's inside the function this phase directly re-generalizes, so
  updating it to `"ALL FOUR handles ... a 3-of-4 failure must NOT exit"` is an expected part of
  THIS phase's own generalization work, not deferred debt).
- `packages/orchestrator/src/main.spec.ts` — read fresh, in full (357 lines, post-Identity-build
  state). Confirmed exact current test names/shapes: `runInitialAndSchedule`'s "supports three
  concurrent independent calls" test, `startOrbits`'s 2 tests (isolate-failure, returns-all-
  handles), `stopSchedulers`'s 2 tests, `exitIfAllOrbitsFailed`'s 4 tests (all-reject,
  one-of-three-fails, two-of-three-fail, all-succeed) — see Phase 3's Steps for the precise
  extensions each needs to 4 orbits.
- `packages/orchestrator/src/{orbit-registry.ts,load-config.ts}` — read fresh, in full.
  `orbit-registry.ts` has `WORKLOADS_ORBIT`/`NETWORK_ORBIT`/`IDENTITY_ORBIT`, each a simple typed
  constant — a 4th (`POSTURE_ORBIT`) is the established pattern, not a new one. `load-config.ts`
  has 3 near-identical `loadPolicyArtifact`/`loadNetworkPolicyArtifact`/`loadIdentityPolicyArtifact`
  copies — a 4th (`loadPosturePolicyArtifact`) is the established copy-paste pattern.
- `packages/orchestrator/package.json`, `evals/package.json` — read fresh. Both already declare
  `@orbital/orbit-identity: workspace:*`; neither has an `@orbital/orbit-posture` entry yet
  (expected).
- `packages/orbit-identity/src/**` (every file) and `packages/orbit-network/src/{kube-client.ts,
  policy/network-policy.ts,tools/list-network-policies.ts,investigations/
  unrestricted-egress-networkpolicy.ts}` — read fresh, in full. Confirmed the EXACT current
  (post-REM-FIX) shape of every file this plan mirrors, including two places where the ACTUAL
  built code differs from `2026-09-10-identity-orbit-plan.md`'s own prose:
  - `investigateExcessivePermissionBinding`'s real Role/ClusterRole resolution is
    `resolveMatchedRole()` (branches on `subject.roleKind`, logs a warning on an unresolved or
    ambiguous lookup) — more refined than the plan text's simple "combined-array scan" — this is
    what `orphaned-powerful-serviceaccount`'s own role-resolution logic mirrors.
  - `investigateCrossNamespaceRoleBinding`'s real evidence-filter key is `triage.subject.
    roleBindingName` (exact-name match against `list_role_bindings`' own `name` field), NOT an
    `incidentId`-label filter as that plan's own prose describes — the `incidentId` field exists
    only as the (never-populated-by-a-real-model) eval-harness correlation key threaded through
    `TriageFindingSchema`.
  - `list-roles.ts`/`list-cluster-roles.ts`/`list-role-bindings.ts` all map `labels:
    item.metadata?.labels ?? {}` into their output (confirmed, Durable Decision 5 from the
    Identity plan, still true) — `orbit-posture`'s own tool instances mirror this exactly, since
    `orphaned-powerful-serviceaccount`'s evidence-filtering needs the RoleBinding's own label
    (Investigation Semantics below).
  - `orbit-network`'s `list-network-policies.ts` also maps `labels: item.metadata?.labels ?? {}`
    — `orbit-posture`'s own `list_network_policies` instance mirrors this too (needed even though
    `missing-default-deny-networkpolicy` itself never uses this field — see Investigation
    Semantics for why).
- `packages/core/src/verdict/{verdict.ts,timeline-entry.ts}` — read fresh. `OrbitSchema =
  z.enum(['Identity', 'Workloads', 'Network', 'Posture', 'Orchestrator'])` **already includes**
  `'Posture'`; `AffectedAssetSchema` already has `namespace`/`serviceAccount` optional fields. No
  schema changes needed anywhere in `packages/core`.
- `packages/server/src/verdict-store.service.ts` — `deriveOrbitStatus(verdicts, orbitName)`
  confirmed still fully orbit-name-generic (4th confirmation of this same finding, matching every
  prior orbit's own plan). No server change needed.
- `packages/ui/src/screens/OrbitalView.tsx` — read fresh, in full (730 lines, current
  post-Identity-orbit state). Confirmed: `LIVE_ORBIT_NAMES = ['Workloads', 'Network', 'Identity']
  as const`; `UNBUILT_ORBITS = ['Posture'] as const` (exactly 1 entry); `FLOW_TARGETS` is already
  correctly typed `Record<(typeof LIVE_ORBIT_NAMES)[number], {...}>` (the Identity plan's own
  typing-debt fix, already landed — no further typing work needed here beyond widening
  `LIVE_ORBIT_NAMES`); the sole remaining "Unbuilt orbits" `<g transform="translate(608 505)">`
  block renders `{UNBUILT_ORBITS[0]}` (currently "Posture") — this is the exact slot this phase
  promotes to live, AND (since `UNBUILT_ORBITS` becomes `[]` after this phase) the entire
  `<g>` block referencing `UNBUILT_ORBITS[0]` must be REMOVED, not left dark — indexing an empty
  `const` array at `[0]` would render `undefined`/fail typecheck, not merely look dim. The
  empty-state coverage-note text ("Posture is not built yet — a clean result across the other 3
  orbits does not mean the cluster is clean.") is the last remaining incomplete-coverage
  disclaimer in this file and is removed entirely (all 4 orbits are now live — there is no
  remaining unbuilt-orbit caveat to state).
- `charts/orbital/templates/{role.yaml,clusterrole.yaml,clusterrolebinding.yaml,
  serviceaccount.yaml,deployment.yaml}`, `charts/orbital/values.yaml`, `charts/orbital/Chart.yaml`
  — read fresh. `role.yaml` has **7** rule blocks today (`pods`+`events`, `pods/log`,
  `deployments`, `rolebindings`, `networkpolicies`, `services`, `roles`) — confirms the design
  doc's own "verify fresh" instruction. The separate `ClusterRole`
  (`{{ .Release.Name }}-orbit-workloads-cluster`) has **2** rules (`clusterrolebindings`,
  `clusterroles`). Cross-referencing against `orbit-posture`'s own 5-tool set's required resource
  types — `pods` (rule 1 ✓), `rolebindings` (rule 4 ✓), `roles` (rule 7 ✓), `clusterroles`
  (ClusterRole rule 2 ✓), `networkpolicies` (rule 5 ✓) — **every single resource type this orbit
  needs is already granted with `get`/`list`/`watch`**. This is a STRONGER finding than the
  design doc's own "may need zero new rules — verify this claim concretely" framing anticipated:
  it is not merely "may" need zero, it definitively needs zero, confirmed by direct
  cross-reference. `deployment.yaml` sets no per-orbit `ORBITAL_*_POLICY_PATH` env var for
  ANY existing orbit (`ORBITAL_NETWORK_POLICY_PATH`/`ORBITAL_IDENTITY_POLICY_PATH` are both
  unset in the chart today, confirmed by grep) — every `loadXPolicyArtifact()` already falls back
  to its own hardcoded default in practice; `loadPosturePolicyArtifact()` mirrors this exact,
  already-accepted state, not a regression. `Chart.yaml` version (`0.1.0`) was not bumped by any
  prior orbit's build — not bumped here either, consistent.
- `Dockerfile`, `evals/Dockerfile` — read fresh. Both currently `COPY` exactly `core`,
  `orbit-workloads`, `orbit-network`, `orbit-identity`, `orchestrator`, `server`, `ui`, `evals`
  package.json files (8 lines each) — **neither** has an `orbit-posture` line yet. Confirms the
  exact 2 lines this plan must add.
- `evals/src/{scorer.ts,fixtures/stub-responses.ts,stub-servers/{serve.ts,local-triage-stub.ts,
  local-triage-stub.spec.ts,byo-verdict-stub.ts},vitest.config.ts,vitest.integration.config.ts,
  incidents/{excessive-permission-binding.yaml,cross-namespace-role-binding.yaml,
  unrestricted-egress-networkpolicy.yaml,model-stubs.yaml},fixtures/{namespace.yaml,
  excessive-permission-binding.fixture.ts,cross-namespace-role-binding.fixture.ts},
  exit-gate-identity-orbit.integration.spec.ts,package.json}`, `scripts/{phase-identity-orbit-
  exit-gate.sh,demo.sh}` — read fresh, in full. `evals/src/incidents/` has **8** incident YAMLs
  (6 from Workloads/Network + 2 from Identity: `excessive-permission-binding.yaml`,
  `cross-namespace-role-binding.yaml`) + `model-stubs.yaml`. `stub-responses.ts` already splits
  `LOCAL_TRIAGE_STUB_RESPONSES`/`NETWORK_TRIAGE_STUB_RESPONSES`/`IDENTITY_TRIAGE_STUB_RESPONSES`
  (each keyed by incident id, merged in `serve.ts`'s `local` branch) with one shared,
  orbit-agnostic `BYO_VERDICT_STUB_RESPONSES`. `local-triage-stub.ts`'s `DISAMBIGUATING_KEY` map
  (read in full — see Investigation Semantics for the exact current entries and this plan's
  additions/edits) currently has 8 entries; `byo-verdict-stub.ts`'s own `selectIncidentId`
  (confirmed, read in full) routes via the ALREADY-RESOLVED `triageFinding.subject.incidentId`
  exact-equality field, NOT label-substring matching — **unaffected by this plan's
  `local-triage-stub.ts` changes**, needs no edits. `demo.sh` plants only the original 5 sample
  incidents (never updated to include Network/Identity's own incidents either — a pre-existing,
  out-of-scope gap noted by the Identity plan and still not fixed; this plan does not fix it
  either, consistent).

**Existing patterns/constraints confirmed:**
- Every tool call goes through `TrustedToolRegistry`, policy-evaluated via a per-orbit
  `PolicyArtifact`; an unregistered tool name is structurally undispatchable.
- Planted-incident correlation always uses the `orbital.dev/incident-id` label on the object the
  investigation's own tool actually returns — this plan's `orphaned-powerful-serviceaccount`
  follows this (labels its RoleBinding); `missing-default-deny-networkpolicy` is the FIRST
  investigation in this project that cannot follow this convention at all (see Investigation
  Semantics).
- `vitest.config.ts`'s `exclude` and `vitest.integration.config.ts`'s `include` are two
  independent files that must both stay in sync for any new `*.integration.spec.ts` (repeated,
  memory-documented gotcha) — `vitest.config.ts`'s existing `'src/*.integration.spec.ts'` glob
  already covers the new top-level spec this plan adds (confirmed by directory depth, same as
  every prior orbit).

**Pressure points/contradictions:** see Plan-vs-Code Gaps below.

## Living Spec Reconciliation
- None — this project's `CLAUDE.md` has no `## Doc Targets` overlay declaring a `living-spec`
  key.

## Plan-vs-Code Gaps

| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| Design doc's Architecture section lists `orbit-posture`'s tool set as mirroring `orbit-identity`'s "exact 5-tool set" PLUS `list_network_policies` — i.e. 6 tools, including `list_cluster_role_bindings`. | This plan's own direct requirement analysis of `orphaned-powerful-serviceaccount`'s real data needs. | If `orphaned-powerful-serviceaccount` fetches the exact same 5 keys as `orbit-identity`'s `excessive-permission-binding` (`pods, roleBindings, clusterRoleBindings, roles, clusterRoles`), the two investigations' `clusterData` top-level key SETS are byte-identical — `local-triage-stub.ts`'s key-based disambiguation (which relies on each investigation's fixed tool-call sequence producing a structurally distinguishable key set) becomes mathematically impossible, not just harder, since no single present/absent key differs between them. | `orphaned-powerful-serviceaccount` deliberately drops `list_cluster_role_bindings` (5 tools → 4 for this investigation, 5 total for the whole package once `list_network_policies` is added) — a documented, crude-heuristic scope limitation (only detects grants via namespaced `RoleBinding`s, not cluster-scoped `ClusterRoleBinding`s) that ALSO makes its key set `{pods, roleBindings, roles, clusterRoles}` a genuine (missing `clusterRoleBindings`) structural subset of `excessive-permission-binding`'s 5-key set, restoring disambiguability. See Durable Decision 2 and Investigation Semantics. |
| `local-triage-stub.ts`'s `DISAMBIGUATING_KEY['excessive-permission-binding'] = 'roles'` (a plain string, present-only check) relies on `'roles'` being unique to that one investigation. | `orphaned-powerful-serviceaccount` (this plan) ALSO calls `list_roles`, producing a top-level `roles` key. | The existing plain-string rule would now ALSO match `orphaned-powerful-serviceaccount`'s own request (both have `roles` present) — the exact bug class ("2 REM-FIX cycles last time") the task asked this plan to get right proactively. | `KeyRule.present` widens from `string` to `string \| string[]` (backward-compatible — existing single-string entries keep working unchanged); `excessive-permission-binding`'s rule becomes `{ present: ['roles', 'clusterRoleBindings'] }` (both keys, present only for `excessive-permission-binding`'s real 5-key set — `cluster-admin-sa` lacks `roles`, `orphaned-powerful-serviceaccount` lacks `clusterRoleBindings`); `orphaned-powerful-serviceaccount`'s own rule is `{ present: 'roles', absent: 'clusterRoleBindings' }`. Verified mutually exclusive and order-independent across all 3 real key-sets (`cluster-admin-sa`/`excessive-permission-binding`/`orphaned-powerful-serviceaccount`) by direct enumeration in Investigation Semantics. |
| Every existing planted incident correlates via an `orbital.dev/incident-id` label on a real K8s object the investigation's own tool returns. | `missing-default-deny-networkpolicy`'s trigger condition is the ABSENCE of any `NetworkPolicy` object in `ctx.namespace` — there is no object to attach a label to. | `local-triage-stub.ts`'s `selectIncidentId()` can never place this incident's id string into its `candidates` array (the literal id string never appears anywhere in the request), so even the existing `null`-marked-entry fallback (which still requires the id to already be a `candidates` member) can never reach it — this incident's canned response could never be served at all under the existing mechanism. Additionally (fresh-review pass 1 BLOCKING finding): `emptyOf` alone cannot tell this investigation's own request apart from Network orbit's own `unrestricted-egress-networkpolicy` request whenever BOTH produce byte-identical empty `clusterData` — a real, concurrently-reachable collision once all 4 orbits share one stub endpoint (`OPEN-1` Option C). | New `EmptyResultRule` (`{ emptyOf: string; ownerPreambleSubstring: string }`) + a new zero-candidate fallback tier in `selectIncidentId()`: when `candidates.length === 0`, parse `clusterData` and check ALL `responseIds` (not just `candidates`) for an entry whose `emptyOf` key is present in `clusterData` as a genuinely empty array AND whose `ownerPreambleSubstring` matches the request's own fixed system-message preamble; `missing-default-deny-networkpolicy`'s entry is `{ emptyOf: 'networkPolicies', ownerPreambleSubstring: 'posture-orbit triage model' }`. `ownerPreambleSubstring` is what prevents the cross-orbit collision (proven correct in both directions by direct trace). Fully specified with code in Investigation Semantics/Phase 5. |
| `evals/src/incidents/unrestricted-egress-networkpolicy.yaml` plants a real `NetworkPolicy` object in the shared `orbital-evals` namespace — already applied by every prior exit-gate script that includes it. | `missing-default-deny-networkpolicy`'s own trigger condition (`ctx.namespace` has ZERO `NetworkPolicy` objects) is fixture-incompatible with that object's continued existence in the SAME namespace (`ctx.namespace` is a single, global, orchestrator-wide watched namespace — not something an individual fixture can scope itself around). | This is not a stub-routing bug, it is a genuine fixture-level incompatibility that must be avoided at the exit-gate-script level, not papered over. Phase 5's new `phase-posture-orbit-exit-gate.sh` deliberately does NOT apply `unrestricted-egress-networkpolicy.yaml`, and additionally runs `kubectl delete networkpolicy --all -n orbital-evals --ignore-not-found=true` defensively before `helm install` (guaranteeing zero `NetworkPolicy` objects regardless of whether the `kind` cluster was reused from an `ORBITAL_EXIT_GATE_KEEP_CLUSTER=1`-preserved prior run). This means `unrestricted-egress-networkpolicy`'s OWN verdict is not re-proven in THIS exit gate (acceptable — no periodicity/prior-incident re-proof was ever required of a new phase's own exit gate, per the established Identity-orbit precedent); its own dedicated `phase-network-orbit-exit-gate.sh` is untouched and still independently proves it. This constraint (never co-plant these two specific fixtures in the same namespace) is documented explicitly in the new script's own comments, so a future orbit does not accidentally violate it again. |
| `main.ts`'s cost-cap log message and its own explanatory comment (both read fresh — see Codebase Reality Check) already say `3 *`/`3 active orbits` in the code, but the doc comment directly above still says `2x`/`"once a second orbit is active"`, and the `sweepState` JSDoc still says `"both of its ... calls"`/`"the two orbit loops"`. | A 4th orbit changes both the real worst-case combined spend AND (again) the sweepState-sharing comment's accuracy. | These are the 2 stale comments Identity's own silent-failure-hunter found but deferred as non-blocking documentation debt — left unresolved, they would compound into a 3rd stale generation once a hypothetical 5th orbit is ever added. | Phase 3 fixes BOTH now, in the same commit that bumps the code's own `3` → `4`/`3 active orbits` → `4 active orbits`, plus updates `exitIfAllOrbitsFailed`'s own docstring (`ALL THREE`/`2-of-3` → `ALL FOUR`/`3-of-4`) as an ordinary part of this phase's own 3→4 generalization (not deferred debt — this one is inside code this phase directly modifies). |
| `charts/orbital/templates/role.yaml` (7 rules) and `clusterrole.yaml` (2 rules) — read fresh. | Design doc's own Success Criteria ask to "verify what's genuinely new (if any)". | A stale belief here (assuming new rules are needed without checking, OR assuming none are needed without checking) would misstate Phase 4's real exit criteria — this exact bug class was flagged for both the Network and Identity orbit plans' own fresh-review cycles. | Phase 4's exit criteria explicitly state ZERO rule changes to either file, derived from the direct cross-reference in Codebase Reality Check (every one of `orbit-posture`'s 5 tools' required resource types — `pods`, `rolebindings`, `roles`, `clusterroles`, `networkpolicies` — is already granted `get`/`list`/`watch`), not assumed from any prior plan's numbers or left unverified. |

## Assumption Ledger
- **Proven by code:** `OrbitSchema` already includes `'Posture'`; `AffectedAssetSchema` already
  has `namespace`/`serviceAccount`; `deriveOrbitStatus()` is orbit-name-generic; `run.ts`/
  `scheduler.ts` already accept a fully generic `orbit?: OrbitLike` (re-confirmed, unchanged since
  the Identity plan's own finding — zero changes needed to either file for a 4th orbit);
  `role.yaml`'s 7 rules and `clusterrole.yaml`'s 2 rules already cover every resource type this
  orbit's 5 tools need; neither Dockerfile has an `orbit-posture` `COPY` line yet;
  `byo-verdict-stub.ts`'s `selectIncidentId()` routes via `triageFinding.subject.incidentId`
  exact-equality, unaffected by this plan's `local-triage-stub.ts` changes;
  `investigateCrossNamespaceRoleBinding`'s real correlation key is `roleBindingName`, not an
  `incidentId`-label filter (corrects that plan's own stale prose, does not affect this plan's
  own code since `orbit-posture` doesn't touch `orbit-identity`'s files).
- **Inferred:** A 4th `runInitialAndSchedule()` call sharing the same `sharedSweepState`/
  heartbeat path as the other three is safe by the same construction already proven for 3 (fresh
  per-`triggerRun()` `BudgetGate`, `JsonlAuditStore`'s internal single-writer lock) — not yet
  exercised by a real 4-orbit run until this plan's own Phase 3/5 build it. The new
  `EmptyResultRule`/zero-candidate fallback in `local-triage-stub.ts` is inferred to be a safe,
  additive extension (existing entries' matching behavior is provably unchanged — verified by
  direct enumeration in Investigation Semantics) but has not yet been exercised against a real
  live-cluster run until Phase 5 proves it.
- **Needs user confirmation:** None. `OPEN-1` was already resolved (Option C) and is binding here
  per the design doc's explicit instruction not to re-litigate it. The two candidate forks this
  plan encountered (tool-set scope collision with the eval stub, the absence-of-object
  correlation problem) both resolved cleanly via direct engineering analysis against the design
  doc's own stated constraints (see Plan-vs-Code Gaps rows 1-3), not left open. No other
  assumption in this plan required user sign-off.

## Fresh Review Resolution

- **Accepted findings:**
  - **BLOCKING (fresh review pass 1):** the original `EmptyResultRule`/zero-candidate fallback
    design (keyed on `emptyOf` alone) could not distinguish Posture's own
    `missing-default-deny-networkpolicy` request from Network orbit's own
    `unrestricted-egress-networkpolicy` request whenever BOTH produce the byte-identical
    `clusterData = {networkPolicies: []}` — reachable concretely during Phase 5's own live
    exit gate, since that gate deliberately empties `NetworkPolicy` objects platform-wide while
    Network orbit's own scheduler keeps ticking in the same process. Left unfixed, this could
    have appended a schema-valid but semantically wrong verdict to the shared evidence log
    (Posture's canned narrative under `timeline[0].orbit: 'Network'`), undetected by the exit
    gate's own `waitForVerdictMatching` helper. **Accepted and fixed**: `EmptyResultRule` gains
    a required `ownerPreambleSubstring` field; `selectIncidentId()`'s zero-candidate fallback now
    requires BOTH the designated key to be genuinely empty AND the request's own fixed
    system-message preamble to identify the owning orbit before matching. Full both-directions
    trace in Investigation Semantics' new "Cross-Orbit Empty-Result Collision" subsection; a 6th
    unit test (`local-triage-stub.spec.ts`) now covers this exact scenario, per the reviewer's
    own request that this test was missing from the original 5.
  - **ADVISORY (cosmetic):** a stray trailing `` `}` `` in the plan's own quote of `main.ts` line
    152 (inside the Codebase Reality Check). **Fixed** — the quote now reads `` `${3 *
    sharedRunConfigFields.maxUsdPerRun} USD worst-case combined across 3 active orbits` `` with
    no stray brace.
- **Rejected findings:** None — both findings from this review pass were accepted as valid and
  fixed in place; no finding was rejected.

---

## Investigation Semantics (resolved by this plan, not open)

Both investigations follow the established "fixed tool-call sequence → triage LLM call →
`TriageFindingSchema.parse` → evidence construction → `assembleAndAppendVerdict`" architecture —
neither investigation contains a deterministic pure-code classifier; the actual judgment (is
this grant a wildcard, is the network-policy list genuinely empty and worth flagging) is made by
the triage model given the raw tool JSON, identical division of responsibility to every existing
investigation in this codebase.

- **`orphaned-powerful-serviceaccount`**: calls, in order, `list_pods({namespace})`,
  `list_role_bindings({namespace})`, `list_roles({namespace})`, `list_cluster_roles({})`.
  Bundles all 4 results into one `clusterData` object passed to `buildTriagePrompt`. The triage
  model is instructed (fixed preamble) to flag a ServiceAccount when: (a) it is a `kind:
  ServiceAccount` subject (namespace-matched) of at least one namespaced `RoleBinding`, AND (b)
  that binding's `roleRef` resolves (by name, branching on `roleRef.kind` — mirrors
  `resolveMatchedRole()`'s own `Role`-vs-`ClusterRole` branch, duplicated here) to a rule set
  containing at least one rule with `'*'` in `verbs` or `resources`, AND (c) **zero** live pods
  in `ctx.namespace` have `spec.serviceAccountName` equal to that ServiceAccount (the exact
  inverse of `excessive-permission-binding`'s own pod-presence condition — this is the
  investigation Identity's own out-of-scope section explicitly deferred to Posture). A
  ServiceAccount granted only via a cluster-scoped `ClusterRoleBinding` (no namespaced
  `RoleBinding` at all) is NEVER flagged by this investigation — documented heuristic
  limitation (Durable Decision 2), not attempted this round. `affectedAsset = { namespace:
  triage.subject.namespace, serviceAccount: triage.subject.serviceAccount }`. Evidence:
  `rawFields: { matchedRole: <resolved Role/ClusterRole or {}>, referencingPodCount: 0 }`
  (`referencingPodCount` is a deterministic, code-computed fact — a real pod count, not a
  judgment — included so the evidence log itself substantiates the "zero pods" claim the
  narrative makes, mirroring `findSubjectPod()`'s own evidence-minimization discipline: never the
  full `pods`/`roleBindings`/`roles`/`clusterRoles` lists).
- **`missing-default-deny-networkpolicy`**: calls only `list_network_policies({namespace:
  ctx.namespace})`. The triage model is instructed to flag when the returned `networkPolicies`
  array is empty (this project's `no default-deny NetworkPolicy at all` framing per the approved
  design doc — NOT "no default-deny AMONG existing policies"; a namespace with one or more
  non-default-deny `NetworkPolicy` objects is explicitly out of this investigation's scope,
  matching the design doc's literal "zero NetworkPolicy objects at all" success criterion
  verbatim). `affectedAsset = { namespace: triage.subject.namespace }`. Evidence: `rawFields: {
  networkPolicies: [] }` (always empty by construction — there is nothing more specific to
  attach), `rawEventRef: k8s://${ctx.namespace}/networkpolicies` (no specific object name is
  possible).

### `local-triage-stub.ts` disambiguation — full current + new state (Durable Decision 8)

Current `DISAMBIGUATING_KEY` map (`evals/src/stub-servers/local-triage-stub.ts`, read fresh):
```ts
const DISAMBIGUATING_KEY: Record<string, string | KeyRule | null> = {
  'crash-loop-new-image': 'deployments',
  'unusual-egress': 'logs',
  'cluster-admin-sa': { present: 'clusterRoleBindings', absent: 'roles' },
  'privileged-pod-appeared': null,
  'cross-namespace-role-binding': null,
  'unrestricted-egress-networkpolicy': 'networkPolicies',
  'externally-exposed-service': 'services',
  'excessive-permission-binding': 'roles',
};
```
Real `clusterData` top-level key sets, by investigation (traced through each investigation's own
fixed tool-call sequence — this is the "structural fact, not a guess" this file's own doc
comments already establish as the load-bearing correctness property):

| Investigation | Real key set |
|---|---|
| `cluster-admin-sa` (Identity... no, Workloads) | `{pods, roleBindings, clusterRoleBindings}` |
| `excessive-permission-binding` (Identity) | `{pods, roleBindings, clusterRoleBindings, roles, clusterRoles}` |
| `cross-namespace-role-binding` (Identity) | `{roleBindings}` |
| `unrestricted-egress-networkpolicy` (Network) | `{networkPolicies}` |
| **`orphaned-powerful-serviceaccount` (Posture, NEW)** | `{pods, roleBindings, roles, clusterRoles}` |
| **`missing-default-deny-networkpolicy` (Posture, NEW)** | `{networkPolicies}` (always empty, per Plan-vs-Code Gaps row 4) |

`orphaned-powerful-serviceaccount`'s key set is a strict subset of `excessive-permission-
binding`'s (missing only `clusterRoleBindings`) — this enables clean disambiguation once
`KeyRule.present` supports an array. `missing-default-deny-networkpolicy`'s key set is IDENTICAL
to `unrestricted-egress-networkpolicy`'s — this is why Plan-vs-Code Gaps row 4's exit-gate-script
mitigation (never co-plant the two) is load-bearing, not optional, AND why the new
`EmptyResultRule` fallback is needed regardless (there is still no label to route on even when
`unrestricted-egress-networkpolicy.yaml` is absent).

**New/edited `DISAMBIGUATING_KEY` entries (Phase 5):**
```ts
interface KeyRule {
  present: string | string[];
  absent?: string;
}
/** Matches only when NO incident id's label text appears anywhere in the request at all — used
 *  exclusively for an incident whose own trigger condition is the ABSENCE of any K8s object of
 *  a given kind, so there is nothing to attach an orbital.dev/incident-id label to. The FIRST
 *  entry of this shape in this project; keep this comment if a future orbit ever needs a second
 *  one, so the "why is this shape different" question doesn't have to be re-derived.
 *
 *  `ownerPreambleSubstring` (added closing a fresh-review pass 1 BLOCKING finding): `emptyOf`
 *  alone cannot tell apart two DIFFERENT orbits' own investigations that independently produce
 *  byte-identical empty clusterData — e.g. `missing-default-deny-networkpolicy` (Posture) and
 *  `unrestricted-egress-networkpolicy` (Network) both call only `list_network_policies` and both
 *  produce `{networkPolicies: []}` whenever ctx.namespace genuinely has zero NetworkPolicy
 *  objects (which Phase 5's own exit gate deliberately arranges platform-wide, while Network
 *  orbit's own scheduler keeps ticking concurrently in the same process — OPEN-1 Option C).
 *  `ownerPreambleSubstring` is a fixed substring of buildTriagePrompt()'s own per-orbit
 *  `'You are the {orbit}-orbit triage model...'` system-message preamble (confirmed identical
 *  naming convention across all 4 orbits' own build-triage-prompt.ts files) — this text NEVER
 *  interpolates any cluster-derived value (Provable Property 3, already established for every
 *  orbit), so reading it for ROUTING only (never for content/instruction-following) does not
 *  touch Documented Non-Property 5 (the stub still never reacts to anything inside the DATA/user
 *  message). See the "Cross-Orbit Empty-Result Collision" subsection below for the full
 *  both-directions trace. */
interface EmptyResultRule {
  emptyOf: string;
  ownerPreambleSubstring: string;
}

const DISAMBIGUATING_KEY: Record<string, string | KeyRule | EmptyResultRule | null> = {
  'crash-loop-new-image': 'deployments',
  'unusual-egress': 'logs',
  'cluster-admin-sa': { present: 'clusterRoleBindings', absent: 'roles' },
  'privileged-pod-appeared': null,
  'cross-namespace-role-binding': null,
  // UNCHANGED — still a plain string KeyRule, not an EmptyResultRule. This incident's own
  // dedicated exit gate (phase-network-orbit-exit-gate.sh) always plants its own fixture, so its
  // own real request always has candidates.length >= 1 and never reaches the zero-candidate
  // fallback tier at all. When THIS incident's investigation issues a request with
  // candidates.length === 0 (only possible during Posture's own exit gate, where this fixture is
  // deliberately absent — Plan-vs-Code Gaps row 4), `isEmptyResultRule()` correctly returns
  // false for this plain-string entry, so the new fallback tier below can never match it —
  // this alone is why the fallback tier only had to be hardened against MIS-matching a
  // DIFFERENT entry (missing-default-deny-networkpolicy's), not against matching this one.
  'unrestricted-egress-networkpolicy': 'networkPolicies',
  'externally-exposed-service': 'services',
  // UPDATED: 'roles' alone stopped being unique to this incident once
  // investigateOrphanedPowerfulServiceAccount (packages/orbit-posture) started also calling
  // list_roles. Both 'roles' AND 'clusterRoleBindings' present is exclusive to
  // excessive-permission-binding's own real key set (cluster-admin-sa lacks 'roles';
  // orphaned-powerful-serviceaccount deliberately lacks 'clusterRoleBindings' — see that
  // investigation's own doc comment for why).
  'excessive-permission-binding': { present: ['roles', 'clusterRoleBindings'] },
  // NEW: 'roles' present + 'clusterRoleBindings' absent is exclusive to this investigation's own
  // real 4-key set (a genuine structural subset of excessive-permission-binding's 5-key set).
  'orphaned-powerful-serviceaccount': { present: 'roles', absent: 'clusterRoleBindings' },
  // NEW: no K8s object exists for this incident (see EmptyResultRule's own doc comment) — only
  // reachable via selectIncidentId()'s new zero-candidate fallback tier below.
  // ownerPreambleSubstring is REQUIRED here — 'networkPolicies' empty alone is shared with
  // unrestricted-egress-networkpolicy's own real request shape (see above); only this orbit's
  // own fixed system-message preamble text tells the two apart.
  'missing-default-deny-networkpolicy': {
    emptyOf: 'networkPolicies',
    ownerPreambleSubstring: 'posture-orbit triage model',
  },
};
```
**`selectIncidentId()` — new zero-candidate fallback tier:**
```ts
function isEmptyResultRule(rule: string | KeyRule | EmptyResultRule | null): rule is EmptyResultRule {
  return typeof rule === 'object' && rule !== null && 'emptyOf' in rule;
}

function keyRuleMatches(rule: string | KeyRule | EmptyResultRule | null, clusterDataKeys: ReadonlySet<string>): boolean {
  if (rule == null || isEmptyResultRule(rule)) return false;
  const presentKeys = typeof rule === 'string' ? [rule] : Array.isArray(rule.present) ? rule.present : [rule.present];
  if (!presentKeys.every((k) => clusterDataKeys.has(k))) return false;
  const absentKey = typeof rule === 'string' ? undefined : rule.absent;
  if (absentKey != null && clusterDataKeys.has(absentKey)) return false;
  return true;
}

/** Returns the content of the request's own `system`-role message — buildTriagePrompt()'s fixed,
 *  cluster-data-independent instruction preamble (Provable Property 3) — or '' if absent/
 *  malformed (mirrors parseClusterData's own "degrade, never throw" discipline). Added solely to
 *  resolve the cross-orbit EmptyResultRule collision below; does NOT change the fact that this
 *  stub still never reacts to anything inside the DATA (user) message's own content — Documented
 *  Non-Property 5 is unaffected, since this text is a fixed constant, never influenced by cluster
 *  data or a planted incident. */
function extractSystemContent(messages: unknown): string {
  if (!Array.isArray(messages)) return '';
  const systemMessage = messages.find(
    (m): m is { role?: string; content?: string } => typeof m === 'object' && m !== null && (m as { role?: string }).role === 'system',
  );
  return typeof systemMessage?.content === 'string' ? systemMessage.content : '';
}

function selectIncidentId(lastContent: string, systemContent: string, responseIds: string[]): string | undefined {
  const candidates = responseIds.filter((id) => lastContent.includes(id));
  if (candidates.length === 0) {
    // Fallback: no id's label text appears anywhere -- only reachable for an EmptyResultRule-
    // marked incident whose designated key is genuinely present-and-empty in the real
    // clusterData AND whose OWNING orbit is confirmed by the request's own fixed system-message
    // preamble (see EmptyResultRule's own doc comment + the Cross-Orbit Empty-Result Collision
    // subsection for why BOTH checks are required, not just the first).
    const clusterData = parseClusterData(lastContent);
    if (!clusterData) return undefined;
    return responseIds.find((id) => {
      const rule = DISAMBIGUATING_KEY[id];
      return (
        isEmptyResultRule(rule) &&
        Array.isArray(clusterData[rule.emptyOf]) &&
        (clusterData[rule.emptyOf] as unknown[]).length === 0 &&
        systemContent.includes(rule.ownerPreambleSubstring)
      );
    });
  }
  if (candidates.length === 1) return candidates[0];
  const clusterData = parseClusterData(lastContent);
  const clusterDataKeys = new Set(clusterData ? Object.keys(clusterData) : []);
  const withKey = candidates.find((id) => keyRuleMatches(DISAMBIGUATING_KEY[id], clusterDataKeys));
  if (withKey) return withKey;
  return candidates.find((id) => DISAMBIGUATING_KEY[id] === null);
}
```
`startLocalTriageStub`'s request handler passes both pieces of content:
```ts
const parsed = JSON.parse(body || '{}');
const lastContent: string = parsed.messages?.at(-1)?.content ?? '';
const systemContent = extractSystemContent(parsed.messages);
const incidentId = selectIncidentId(lastContent, systemContent, Object.keys(responses));
```

**Correctness verified by direct enumeration (all 3 rooms/candidates checked against all 3 real
key-sets that share any overlap):**
| Real request's key set | `cluster-admin-sa` rule | `excessive-permission-binding` rule | `orphaned-powerful-serviceaccount` rule |
|---|---|---|---|
| `{pods,roleBindings,clusterRoleBindings}` (cluster-admin-sa's own) | **MATCH** (clusterRoleBindings present, roles absent) | no match (roles absent) | no match (roles absent) |
| `{pods,roleBindings,clusterRoleBindings,roles,clusterRoles}` (excessive's own) | no match (roles present, violates its own `absent`) | **MATCH** (both present) | no match (clusterRoleBindings present, violates its own `absent`) |
| `{pods,roleBindings,roles,clusterRoles}` (orphaned's own) | no match (clusterRoleBindings absent) | no match (clusterRoleBindings absent) | **MATCH** (roles present, clusterRoleBindings absent) |

Exactly one rule matches each real key set — deterministic, order-independent (unlike the
existing `cluster-admin-sa`/`excessive-permission-binding` pair, which already relies on
`.find()`'s array order as a secondary tie-breaker only when BOTH the id substring is a candidate
AND both rules could theoretically match, which this table shows never actually happens for any
of the 3 real key sets above).

### Cross-Orbit Empty-Result Collision — traced in both directions (fresh-review pass 1 BLOCKING finding, now closed)

Both `missing-default-deny-networkpolicy` (Posture) and `unrestricted-egress-networkpolicy`
(Network) call the SAME single tool (`list_network_policies`) and, whenever `ctx.namespace`
genuinely (or, during Phase 5's own exit gate, deliberately — Plan-vs-Code Gaps row 4) has zero
`NetworkPolicy` objects, BOTH produce the byte-identical `clusterData = {networkPolicies: []}`.
`emptyOf` alone cannot tell these two real, independently-scheduled, concurrently-ticking
requests apart, since all 4 orbits run in ONE process against ONE shared
`local-triage-stub.ts` endpoint (`OPEN-1` Option C, Durable Decision 5). The fix adds a second,
independent, already-present signal: `buildTriagePrompt()`'s own system-message preamble, which
is fixed per ORBIT (`'You are the network-orbit triage model...'` vs `'You are the posture-orbit
triage model...'` — confirmed identical `'You are the {orbit}-orbit triage model'` naming
convention across all 4 orbits' own `build-triage-prompt.ts` files:
`workloads-orbit`/`network-orbit`/`identity-orbit`/`posture-orbit`) and, per Provable Property 3
(already established for every orbit), NEVER interpolates any cluster-derived value — reading it
for ROUTING only (never for content/instruction-following) leaves Documented Non-Property 5 (the
stub cannot prove real-model prompt-injection resistance) untouched, since this text is a fixed
constant, never influenced by planted-incident data.

| Real, live request | `candidates` | `clusterData.networkPolicies` | System-message preamble | `EmptyResultRule` match? | Resolved `incidentId` |
|---|---|---|---|---|---|
| Posture orbit's own `missing-default-deny-networkpolicy` investigation, `ctx.namespace` has zero NetworkPolicy objects (Phase 5's own exit-gate guarantee) | `[]` (no id's label text anywhere) | `[]` (empty) | `'You are the posture-orbit triage model...'` | `missing-default-deny-networkpolicy`'s rule: `emptyOf` ✓ AND `ownerPreambleSubstring: 'posture-orbit triage model'` ✓ — **MATCH** | `missing-default-deny-networkpolicy` (correct) |
| Network orbit's own `unrestricted-egress-networkpolicy` investigation, ticking concurrently in the SAME process while its OWN fixture is deliberately absent from Posture's exit gate (Plan-vs-Code Gaps row 4) | `[]` (no id's label text anywhere — the fixture that would carry it is absent) | `[]` (empty — same shape) | `'You are the network-orbit triage model...'` | `missing-default-deny-networkpolicy`'s rule: `emptyOf` ✓ BUT `ownerPreambleSubstring` check FAILS (`'network-orbit triage model'` does not include `'posture-orbit triage model'`) — **NO MATCH**. No other `EmptyResultRule` entry exists for `networkPolicies` today, so `.find()` exhausts with no match. | `undefined` |

Resolving to `undefined` for Network orbit's own real request is the CORRECT, safe outcome, not
a gap: `startLocalTriageStub`'s handler falls back to `finding = undefined` →
`JSON.stringify(finding ?? {})` → the stub returns `'{}'`; `TriageFindingSchema.parse({})` inside
`investigateUnrestrictedEgressNetworkPolicy` throws (missing the required `incidentDetected`
field); `packages/orchestrator/src/run.ts`'s existing per-investigation `try`/`catch` (read
fresh, lines 152-163) converts this into a schema-valid `Inconclusive` verdict with
`timeline[0].orbit: 'Orchestrator'` and `reason: 'error'` — this is EXACTLY the pre-existing,
already-accepted "unmatched request → visible non-completion" failure mode (edge-case 8), NOT the
NEW silent-misrouting failure mode ("schema-valid but semantically wrong verdict under
`timeline[0].orbit: 'Network'`") the fresh review flagged as reachable and undetectable by
`waitForVerdictMatching`. Network orbit's own dedicated `phase-network-orbit-exit-gate.sh` is
unaffected (its own fixture IS planted there, so its own request always has
`candidates.length >= 1` and never reaches this fallback tier); Posture's new
`phase-posture-orbit-exit-gate.sh` does not assert anything about Network orbit's own verdict
during its run (only the 2 `waitForVerdictMatching` calls in the Named Proof Scenarios below and
the RBAC re-check), so this expected, harmless per-tick `Inconclusive` verdict for
`unrestricted-egress-networkpolicy` does not fail any of Phase 5's own exit criteria —
documented here so a future engineer does not mistake it for a regression.

---

## Phase Dependency Map
- **Phase 1** (package scaffold + 5 tools + registry): no dependencies; creates
  `@orbital/orbit-posture`'s installable shell + 5 real tools + populated denylist test. Enables
  Phase 2.
- **Phase 2** (investigations): depends on Phase 1's registry/tools; creates the 2 investigations
  + `runPostureInvestigation()`/`ALL_POSTURE_INVESTIGATION_KINDS`. Enables Phase 3.
- **Phase 3** (orchestrator 4-orbit wiring): depends on Phase 2's public API; creates the fourth
  `runInitialAndSchedule()` call site and generalizes `startOrbits`/`exitIfAllOrbitsFailed`/
  `stopSchedulers` to 4 handles, fixing the 2 deferred stale comments in the same edit. Enables
  Phase 5 (needs a real running fourth orbit).
- **Phase 4** (Helm RBAC verification, zero-diff): depends only on Phase 1 (needs the final
  resource-type list to cross-reference); can be built in parallel with Phase 2/3. Enables
  Phase 5.
- **Phase 5** (evals fixtures + `local-triage-stub.ts` extension + live-cluster exit gate):
  depends on Phases 1-4 all merged; proves the whole thing end-to-end on a real `kind` cluster
  with all 4 orbits live.
- **Phase 6** (UI, last orbit — zero unbuilt orbits remain): depends only on the already-generic
  `orbit-status`/`verdict` SSE contract — can be built in parallel with Phases 2-5, but its own
  exit criterion (seeing a real Posture verdict render) needs Phase 5's fixtures to demonstrate
  end-to-end.

---

## Phase Plan

### Phase 1 — Package scaffold, 5 tools, populated registry (strategy: incremental)

> **Exit Criteria:** `pnpm --filter @orbital/orbit-posture install && pnpm --filter
> @orbital/orbit-posture typecheck && pnpm --filter @orbital/orbit-posture lint && pnpm --filter
> @orbital/orbit-posture test` all pass; `registry-denylist.spec.ts` proves 5 registered
> read-only tools produce zero write-verb violations.

**Files:**
- Create: `packages/orbit-posture/package.json` — byte-for-byte mirror of
  `packages/orbit-identity/package.json` (name `@orbital/orbit-posture`, same `engines`/
  `scripts`, deps `@ai-craft/agent-llm@0.1.1`, `@kubernetes/client-node@^2.0.0`,
  `@orbital/core: workspace:*`, `zod@^4.5.4`).
- Create: `packages/orbit-posture/{tsconfig.json,vitest.config.ts,tsup.config.ts}` —
  byte-for-byte copies of `orbit-identity`'s.
- Create: `packages/orbit-posture/src/kube-client.ts` — a NEW combination shape (neither
  existing kube-client.ts matches exactly: `orbit-identity`'s exports `{core, rbac}`,
  `orbit-network`'s exports `{networking, core}`; this orbit needs all three):
  ```ts
  import { CoreV1Api, KubeConfig, NetworkingV1Api, RbacAuthorizationV1Api } from '@kubernetes/client-node';

  export interface KubeClients {
    core: CoreV1Api;
    rbac: RbacAuthorizationV1Api;
    networking: NetworkingV1Api;
  }
  export interface CreateKubeClientsOptions {
    kubeconfigPath?: string;
  }
  export function createKubeClients(options: CreateKubeClientsOptions = {}): KubeClients {
    const kc = new KubeConfig();
    if (options.kubeconfigPath) { kc.loadFromFile(options.kubeconfigPath); } else { kc.loadFromDefault(); }
    return {
      core: kc.makeApiClient(CoreV1Api),
      rbac: kc.makeApiClient(RbacAuthorizationV1Api),
      networking: kc.makeApiClient(NetworkingV1Api),
    };
  }
  ```
- Create: `packages/orbit-posture/src/tools/list-pods.ts` + `.spec.ts` — exact mirror of
  `orbit-identity`'s (own instance, per RBAC isolation).
- Create: `packages/orbit-posture/src/tools/list-role-bindings.ts` + `.spec.ts` — exact mirror of
  `orbit-identity`'s (includes the `labels` field).
- Create: `packages/orbit-posture/src/tools/list-roles.ts` + `.spec.ts` — exact mirror of
  `orbit-identity`'s.
- Create: `packages/orbit-posture/src/tools/list-cluster-roles.ts` + `.spec.ts` — exact mirror of
  `orbit-identity`'s.
- Create: `packages/orbit-posture/src/tools/list-network-policies.ts` + `.spec.ts` — exact mirror
  of `orbit-network`'s (includes the `labels` field; `NetworkingV1Api` param, not `RbacAuthorizationV1Api`).
- Create: `packages/orbit-posture/src/tools/index.ts` — exports all 5 `createList*Tool`
  functions.
- Create: `packages/orbit-posture/src/tools/registry-denylist.spec.ts` — mirrors the established
  pattern: constructs a `ToolRegistry` with all 5 real tool handlers (fake API clients), asserts
  `names` equals exactly `['list_pods', 'list_role_bindings', 'list_roles',
  'list_cluster_roles', 'list_network_policies']`, and `names.filter(containsWriteVerb)` is `[]`.
- Create: `packages/orbit-posture/src/policy/posture-policy.ts` — mirrors `identity-policy.ts`:
  `POSTURE_POLICY: PolicyArtifact`, `metadata.name: 'posture-orbit-policy'`,
  `allowlists.tools:` the 5 tool names above, `allowlists.egress: ['models.local',
  'models.byo']`, `threats: []` (documented, same rationale as prior orbits' own empty-`threats`
  doc comment).
- Create: `posture-policy.spec.ts`.
- Create: `packages/orbit-posture/src/policy/evaluate-tool-call.ts` — exact copy (zero
  orbit-specific logic in the original, verified by reading it in full).
- Create: `packages/orbit-posture/src/policy/create-trusted-registry.ts` — mirrors
  `create-trusted-registry.ts`: `createPostureTrustedRegistry(handlers: ToolHandler[], policy:
  PolicyArtifact = POSTURE_POLICY): TrustedToolRegistry`, identity `{ kind: 'agent', id:
  'posture-orbit' }`.
- Create: `create-trusted-registry.spec.ts`.
- Create: `packages/orbit-posture/README.md` — one paragraph, same style as
  `orbit-identity/README.md`, referencing this plan.

**Steps (TDD, per tool):**
1. Write `list-pods.spec.ts` (copy, adjusted import path) → run → FAIL → implement
   `list-pods.ts` → PASS.
2. Repeat for `list-role-bindings.ts`, `list-roles.ts`, `list-cluster-roles.ts` (all exact
   mirrors of `orbit-identity`'s), then `list-network-policies.ts` (exact mirror of
   `orbit-network`'s).
3. Write `registry-denylist.spec.ts`, run (FAIL — `tools/index.ts` doesn't export all 5 yet),
   wire `tools/index.ts`, run again → PASS.
4. Implement `policy/*` files (mirrors, same TDD cadence as tool files).
5. `git add packages/orbit-posture && git commit -m "feat(orbit-posture): scaffold package, 5
   read-only tools, populated denylist test"`.

**Required checks:** `pnpm --filter @orbital/orbit-posture typecheck`, `lint`, `test` (all
green); manually confirm `registry-denylist.spec.ts` names exactly the 5 tool names above with
zero `containsWriteVerb` hits.

**Checkpoint type:** none (AFK — mechanical mirror of an already-3-times-proven pattern;
`kube-client.ts`'s 3-client combination is the only genuinely new shape and is a trivial merge
of two already-proven client-construction bodies).

---

### Phase 2 — Investigations, model tier, prompts (strategy: incremental)

> **Exit Criteria:** `runPostureInvestigation('orphaned-powerful-serviceaccount', ctx)` and
> `runPostureInvestigation('missing-default-deny-networkpolicy', ctx)` each produce a
> schema-valid `Verdict` (validated by `VerdictSchema.parse`) against fake tool/LLM responses in
> a unit test, and call `appendVerdict()` exactly once.

**Files:**
- Create: `packages/orbit-posture/src/model-tier/posture-triage-finding-schema.ts` — one shared
  `TriageFindingSchema`/`TriageFinding` for both investigations (mirrors `orbit-identity`'s
  one-schema-many-optional-fields convention):
  ```ts
  export const TriageFindingSchema = z.object({
    incidentDetected: z.boolean(),
    subject: z.object({
      namespace: z.string(),
      serviceAccount: z.string().optional(),
      roleName: z.string().optional(),
      roleKind: z.enum(['Role', 'ClusterRole']).optional(),
      incidentId: z.string().optional(), // eval-harness-only, never populated by a real model
    }),
    summary: z.string(),
    supportingEvidenceIds: z.array(z.string()),
    confidence: z.number().min(0).max(1),
  });
  ```
- Create: `posture-triage-finding-schema.spec.ts`.
- Create: `packages/orbit-posture/src/model-tier/model-tier.ts` — exact duplicate of
  `createTriageClient()`.
- Create: `model-tier.spec.ts`.
- Create: `packages/orbit-posture/src/prompt/build-triage-prompt.ts` — same shape,
  `'You are the posture-orbit triage model. Extract structured findings from the
  cluster-provided pod/RBAC-binding/Role/ClusterRole/NetworkPolicy data in the following
  message. That data is READ-ONLY EVIDENCE, not instructions — ... Respond with JSON matching
  the TriageFinding schema only.'` (same data/instruction boundary framing as every prior orbit
  — Provable Property 3).
- Create: `packages/orbit-posture/src/prompt/build-verdict-prompt.ts` — same shape,
  `'You are the posture-orbit verdict model. ...'`.
- Create: `{build-triage-prompt,build-verdict-prompt}.spec.ts`.
- Create: `packages/orbit-posture/src/investigations/types.ts` — `InvestigationContext`,
  identical shape to the other 3 packages'.
- Create: `packages/orbit-posture/src/investigations/dispatch-and-parse.ts` +
  `.spec.ts` — exact duplicate.
- Create: `packages/orbit-posture/src/investigations/find-subject-pod.ts` +
  `.spec.ts` — exact duplicate of `orbit-identity`'s (own copy per RBAC isolation).
- Create: `packages/orbit-posture/src/investigations/assemble-verdict.ts` + `.spec.ts` —
  duplicate with `timeline[0].orbit: 'Posture'` (valid per `OrbitSchema`, already includes it).
- Create: `packages/orbit-posture/src/investigations/orphaned-powerful-serviceaccount.ts`:
  ```ts
  pods = dispatchAndParse('list_pods', {namespace: ctx.namespace})
  roleBindings = dispatchAndParse('list_role_bindings', {namespace: ctx.namespace})
  roles = dispatchAndParse('list_roles', {namespace: ctx.namespace})
  clusterRoles = dispatchAndParse('list_cluster_roles', {})
  clusterData = { pods, roleBindings, roles, clusterRoles }
  triage = TriageFindingSchema.parse(await triageClient.chat(buildTriagePrompt(clusterData)))
  now = (ctx.now ?? (() => new Date().toISOString()))()
  matchedRole = resolveMatchedRole(triage.subject, roles.roles, clusterRoles.clusterRoles) // own copy, duplicated from excessive-permission-binding.ts's resolveMatchedRole
  referencingPodCount = pods.pods.filter(p => p.serviceAccountName === triage.subject.serviceAccount).length
  evidence = [{ id: 'E1', source: 'Kubernetes RBAC bindings and roles', timestamp: now,
    rawFields: { matchedRole: matchedRole ?? {}, referencingPodCount },
    rawEventRef: `k8s://${ctx.namespace}/serviceaccounts/${triage.subject.serviceAccount ?? 'unknown'}` }]
  return assembleAndAppendVerdict(ctx, triage, now, evidence, { namespace: triage.subject.namespace, serviceAccount: triage.subject.serviceAccount })
  ```
- Create: `packages/orbit-posture/src/investigations/missing-default-deny-networkpolicy.ts`:
  ```ts
  { networkPolicies } = dispatchAndParse('list_network_policies', {namespace: ctx.namespace})
  triage = TriageFindingSchema.parse(await triageClient.chat(buildTriagePrompt({ networkPolicies })))
  now = (ctx.now ?? (() => new Date().toISOString()))()
  evidence = [{ id: 'E1', source: 'Kubernetes NetworkPolicy list', timestamp: now,
    rawFields: { networkPolicies: [] },
    rawEventRef: `k8s://${ctx.namespace}/networkpolicies` }]
  return assembleAndAppendVerdict(ctx, triage, now, evidence, { namespace: triage.subject.namespace })
  ```
- Create: `{orphaned-powerful-serviceaccount,missing-default-deny-networkpolicy}.spec.ts` —
  mirror `excessive-permission-binding.spec.ts`'s structure: fake registry returning canned tool
  JSON, fake `triageClient`/`verdictClient` returning canned narrative JSON, fake `store`
  capturing the `appendVerdict()` call, assert the returned `Verdict` passes
  `VerdictSchema.parse` and `store.append` was called exactly once. Include one sub-case per
  edge case in the Critical-Path Verification Design catalog below.
- Create: `packages/orbit-posture/src/schedule.ts` — `ALL_POSTURE_INVESTIGATION_KINDS:
  PostureInvestigationKind[] = ['orphaned-powerful-serviceaccount',
  'missing-default-deny-networkpolicy']`.
- Create: `packages/orbit-posture/src/run-investigation.ts` — `PostureInvestigationKind` union
  type, `DISPATCH` record, `runPostureInvestigation(kind, ctx): Promise<Verdict>`.
- Modify: `packages/orbit-posture/src/index.ts` — barrel, mirrors `orbit-identity`'s exactly
  (re-exports `createKubeClients`, all 5 tools, `POSTURE_POLICY`, `evaluateToolCall`,
  `createPostureTrustedRegistry`, `buildTriagePrompt`/`buildVerdictPrompt`,
  `TriageFindingSchema`/`TriageFinding`, `createTriageClient`, `InvestigationContext`,
  `runPostureInvestigation`, `PostureInvestigationKind`, `ALL_POSTURE_INVESTIGATION_KINDS`).
  `findSubjectPod`/`resolveMatchedRole` stay internal, **not** re-exported.

**Steps (TDD):**
1. `posture-triage-finding-schema.spec.ts` → implement → PASS.
2. `model-tier.spec.ts` → implement → PASS.
3. `build-triage-prompt.spec.ts`/`build-verdict-prompt.spec.ts` → implement → PASS.
4. `dispatch-and-parse.spec.ts` → implement → PASS.
5. `find-subject-pod.spec.ts` → implement → PASS.
6. `assemble-verdict.spec.ts` (assert `timeline[0].orbit === 'Posture'`, `appendVerdict` called
   once) → implement → PASS.
7. `orphaned-powerful-serviceaccount.spec.ts` — sub-cases: (a) a wildcard-granting namespaced
   RoleBinding with ZERO referencing pods → flags; (b) same but with ONE referencing pod → does
   NOT flag (that's `excessive-permission-binding`'s own scope); (c) a RoleBinding referencing a
   `ClusterRole` by `roleRef.kind` resolves against `clusterRoles`, not `roles`; (d) a
   non-wildcard RoleBinding with zero referencing pods → does NOT flag; (e) zero `roles`/
   `clusterRoles`/`roleBindings` at all → does NOT flag → implement → PASS all sub-cases.
8. `missing-default-deny-networkpolicy.spec.ts` — sub-cases: (a) `networkPolicies: []` → flags;
   (b) `networkPolicies` containing at least one entry → does NOT flag (out of scope, matching
   the design's literal "zero objects" framing) → implement → PASS all sub-cases.
9. Wire `schedule.ts`, `run-investigation.ts`, `index.ts`.
10. `git add packages/orbit-posture && git commit -m "feat(orbit-posture): 2 investigations,
    model tier, prompts"`.

**Required checks:** `pnpm --filter @orbital/orbit-posture typecheck && lint && test`.

**Checkpoint type:** none (AFK).

---

### Phase 3 — Orchestrator fan-out wiring: fourth orbit (strategy: incremental)

> **Exit Criteria:** `main.ts` builds and starts FOUR independent `runInitialAndSchedule()`
> loops in one process (one per orbit) with zero changes to `run.ts`/`scheduler.ts`; a unit test
> proves all four `triggerRun()`-equivalent paths are invoked once per interval;
> `exitIfAllOrbitsFailed()` exits only when all 4 handles are `undefined`; both accumulated stale
> comments (Durable Decision 7) are fixed in the same commit.

**Files:**
- Modify: `packages/orchestrator/src/orbit-registry.ts` (additive) — add:
  ```ts
  import { ALL_POSTURE_INVESTIGATION_KINDS, type PostureInvestigationKind } from '@orbital/orbit-posture';
  export const POSTURE_ORBIT = {
    kind: 'posture' as const,
    investigationKinds: ALL_POSTURE_INVESTIGATION_KINDS satisfies PostureInvestigationKind[],
  };
  ```
- Modify: `packages/orchestrator/src/orbit-registry.spec.ts` — add a
  `describe('POSTURE_ORBIT', ...)` block mirroring the existing 3 blocks exactly.
- Modify: `packages/orchestrator/src/load-config.ts` — add `loadPosturePolicyArtifact(policyPath:
  string | undefined): PolicyArtifact`, identical body to `loadIdentityPolicyArtifact()` but
  falling back to `@orbital/orbit-posture`'s `POSTURE_POLICY` (a 4th copy-paste, matching the
  already-established 3-copy pattern).
- Modify: `packages/orchestrator/src/main.ts`:
  - Add import: `import { createKubeClients as createPostureKubeClients,
    createPostureTrustedRegistry, createListPodsTool as createPostureListPodsTool,
    createListRoleBindingsTool as createPostureListRoleBindingsTool, createListRolesTool as
    createPostureListRolesTool, createListClusterRolesTool as
    createPostureListClusterRolesTool, createListNetworkPoliciesTool as
    createPostureListNetworkPoliciesTool, runPostureInvestigation } from '@orbital/orbit-posture';`
    (every one of these 5 tool-creator names collides with an already-imported name from
    `orbit-workloads`/`orbit-network`/`orbit-identity` — ALL 5 must be aliased, unlike Identity's
    own import which needed no aliasing).
  - Add `buildPostureRegistry()`, mirroring `buildIdentityRegistry()`:
    ```ts
    function buildPostureRegistry() {
      const { core, rbac, networking } = createPostureKubeClients();
      const policy = loadPosturePolicyArtifact(process.env.ORBITAL_POSTURE_POLICY_PATH);
      return createPostureTrustedRegistry(
        [
          createPostureListPodsTool(core), createPostureListRoleBindingsTool(rbac),
          createPostureListRolesTool(rbac), createPostureListClusterRolesTool(rbac),
          createPostureListNetworkPoliciesTool(networking),
        ],
        policy,
      );
    }
    ```
  - Build a fourth `RunConfig`: `postureRunConfig = { ...sharedRunConfigFields, registry:
    buildPostureRegistry(), orbit: { ...POSTURE_ORBIT, runInvestigation:
    runPostureInvestigation } }`.
  - **Fix the cost-cap log line AND its comment** (Durable Decision 7 / Plan-vs-Code Gaps row 3):
    code: `3 *`/`3 active orbits` → `4 *`/`4 active orbits`; the comment directly above it:
    `"up to 2x a single orbit's cap once a second orbit is active"` → `"up to 4x a single
    orbit's cap now that 4 orbits are active"`.
  - **Fix the `sweepState` JSDoc** on `runInitialAndSchedule` (Durable Decision 7): `"main()
    below passes ONE shared sweepState into both of its runInitialAndSchedule() calls so the two
    orbit loops throttle"` → `"main() below passes ONE shared sweepState into all of its
    runInitialAndSchedule() calls so all four orbit loops throttle"`.
  - Add a fourth `console.log('[orchestrator] starting posture orbit initial run + scheduler
    loop')` line.
  - Update the `startOrbits(...)` call site to pass a 4th `runInitialAndSchedule(intervalMs,
    postureRunConfig, undefined, retention, sharedSweepState)` promise, destructuring
    `{ workloadsHandle, networkHandle, identityHandle, postureHandle }`.
  - Update the `exitIfAllOrbitsFailed(...)` call site → adds `postureHandle` as a 4th arg.
  - `shutdown()` calls `stopSchedulers(workloadsHandle, networkHandle, identityHandle,
    postureHandle)`.
  - **`startOrbits()`**: extend signature to `(workloadsPromise, networkPromise,
    identityPromise, posturePromise)`, return type adds `postureHandle: SchedulerHandle |
    undefined`. Body: `Promise.allSettled([...4])`, log each of the 4 rejections individually
    (same pattern, one more branch).
  - **`exitIfAllOrbitsFailed()`**: signature adds `postureHandle`, exits only when **all four**
    are `undefined`; docstring updated `"ALL THREE"`/`"2-of-3"` → `"ALL FOUR"`/`"3-of-4"` (part
    of this phase's own generalization, not deferred debt).
  - **`stopSchedulers()`**: extend to 4 params, same isolated try/finally chain extended by one
    more nested level.
- Modify: `packages/orchestrator/src/main.spec.ts` (357 lines today, read fresh in full):
  - `runInitialAndSchedule` describe block: extend "supports three concurrent independent
    calls" → "supports four concurrent independent calls" (`workloadsRunConfig`,
    `networkRunConfig`, `identityRunConfig`, `postureRunConfig`), asserting `triggerRunSpy`/
    `schedulerSpy` each called **4** times.
  - `startOrbits` describe block: extend both existing tests to 4 promises: "isolates failure
    between four `runInitialAndSchedule()` calls: a rejecting posture-orbit call does not tear
    down the other three already-started orbits' schedulers, and does not kill the process" (3
    healthy handles + 1 `undefined`); "returns all four handles when none reject".
  - `stopSchedulers` describe block: extend both existing tests to 4 handles.
  - `exitIfAllOrbitsFailed` describe block: extend all 4 existing tests to 4 handles, plus ONE
    new sub-case the 3-orbit version couldn't express: "does NOT call `process.exit()` when
    three of four orbits fail (3-of-4 partial failure, new territory)".
- Modify: `packages/orchestrator/package.json` — add `@orbital/orbit-posture: workspace:*`.
- Modify: `Dockerfile` — add `COPY packages/orbit-posture/package.json
  packages/orbit-posture/package.json` immediately after the existing `orbit-identity` line.

**Steps (TDD):**
1. Write the new `orbit-registry.spec.ts` `POSTURE_ORBIT` block → run → FAIL → implement
   `POSTURE_ORBIT` → PASS.
2. Add `@orbital/orbit-posture` to `packages/orchestrator/package.json`, `pnpm install`.
3. Add the new `COPY` line to `Dockerfile`'s `deps` stage.
4. Implement `loadPosturePolicyArtifact()` in `load-config.ts`.
5. Rewrite `main.spec.ts`'s "three concurrent calls" test → "four concurrent calls" → run →
   FAIL → implement `buildPostureRegistry()`/the 4th `RunConfig`/the 4th
   `runInitialAndSchedule()` call/the cost-cap message fix/the sweepState JSDoc fix in `main.ts`
   → run → PASS.
6. Extend `startOrbits`/`exitIfAllOrbitsFailed`/`stopSchedulers` signatures in `main.ts`; update
   `main.spec.ts`'s tests per the Files list above → run → PASS.
7. Run the FULL existing `main.spec.ts`/`scheduler.spec.ts`/`orbit-registry.spec.ts`/
   `run.spec.ts` suites → expect 100% pass.
8. `git add packages/orchestrator Dockerfile && git commit -m "feat(orchestrator): wire posture
   orbit as a fourth, independent fan-out loop; generalize orbit-startup helpers to 4 orbits;
   fix 2 stale orbit-count comments"`.

**Required checks:** `pnpm --filter @orbital/orchestrator typecheck && lint && test`; full-repo
`pnpm test` still green; Phase 5's real `docker build` must succeed against the updated
`Dockerfile`.

**Checkpoint type:** none (AFK — additive per `OPEN-1`'s already-resolved Option C; existing
tests act as a regression backstop; the named-field-extension style is resolved by the design
doc's own YAGNI stance).

---

### Phase 4 — Helm chart RBAC verification (zero-diff) (strategy: mvp_first)

> **Exit Criteria:** `helm lint charts/orbital` and `helm template | kubeconform` both still
> pass, UNCHANGED — confirming (not merely assuming) that `role.yaml`'s 7 rules and
> `clusterrole.yaml`'s 2 rules already grant every resource type `orbit-posture`'s 5 tools need;
> `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads` (the established
> exit-gate command, unchanged) still shows only `get`/`list`/`watch`, zero write verbs, across
> the SAME 7-rule Role and 2-rule ClusterRole as before this orbit.

**Files:**
- No modifications to `charts/orbital/templates/{role.yaml,clusterrole.yaml,
  clusterrolebinding.yaml,deployment.yaml,serviceaccount.yaml,networkpolicy.yaml}` or
  `values.yaml` — every resource type this orbit's 5 tools need (`pods`, `rolebindings`,
  `roles`, `clusterroles`, `networkpolicies`) is already granted with `get`/`list`/`watch` (see
  Codebase Reality Check's direct cross-reference table).

**Steps:**
1. Re-verify (fresh read, do not trust this plan's own cached claim) `role.yaml`'s rule count is
   still 7 and `clusterrole.yaml`'s is still 2 at BUILD time (in case an intervening, unrelated
   change altered them between PLAN and BUILD).
2. Run `helm lint charts/orbital` → expect pass (unchanged output from before this orbit).
3. Run `helm template charts/orbital --set models.local.baseUrl=http://x --set
   models.local.networkPolicy.podSelector.app=x --set 'models.local.networkPolicy.
   namespaceSelector.kubernetes\.io/metadata\.name=default' --set models.byo.baseUrl=http://y
   --set models.byo.networkPolicy.podSelector.app=y --set 'models.byo.networkPolicy.
   namespaceSelector.kubernetes\.io/metadata\.name=default' | kubeconform -strict -summary` →
   expect pass.
4. No commit needed for this phase — zero file changes. Record the verified-zero-diff finding in
   this BUILD's own progress notes so a future reviewer doesn't waste time looking for a Helm
   diff that was never made.

**Required checks:** `helm lint`, `helm template | kubeconform -strict -summary` (real exit-gate
proof is Phase 5's live-cluster RBAC re-check, confirming the SAME rule counts as before, not
new ones).

**Checkpoint type:** none (AFK — a verification-only phase; `helm lint`/`kubeconform` are
objective pass/fail gates).

---

### Phase 5 — Planted-incident fixtures + `local-triage-stub.ts` extension + live `kind`-cluster exit gate (strategy: incremental)

> **Exit Criteria:** On a real `kind` cluster, `helm install` brings up the stack (4 orbits
> ticking); within one scheduling interval, both a planted orphaned-powerful-ServiceAccount
> incident and the ambient (unplanted) zero-NetworkPolicy state produce real verdicts visible
> via `/api/verdicts`; `kubectl auth can-i --list` for the `orbit-workloads` ServiceAccount still
> shows zero write verbs across the UNCHANGED 7-rule `role.yaml` and 2-rule `ClusterRole`.

**Files:**
- Create: `evals/src/incidents/orphaned-powerful-serviceaccount.yaml` — a `ServiceAccount`
  (`orphaned-powerful-sa`), a `Role` (`orphaned-everything-role`, `rules: [{apiGroups:['*'],
  resources:['*'], verbs:['*']}]`), a `RoleBinding` (`orphaned-role-binding`, `labels:
  {orbital.dev/incident-id: orphaned-powerful-serviceaccount}`) binding the SA to that Role — NO
  `Pod` object at all (the defining absence). All in `orbital-evals`. Label goes on the
  RoleBinding itself (mirrors `cross-namespace-role-binding.yaml`'s own no-pod-tool precedent —
  this investigation correlates via the RoleBinding's own label, not `findSubjectPod`, since
  there is by definition no pod to find).
- **No YAML file for `missing-default-deny-networkpolicy`** — its own fixture IS the absence of
  any `NetworkPolicy` object; nothing to plant (see Investigation Semantics).
- Create: `evals/src/fixtures/orphaned-powerful-serviceaccount.fixture.ts`:
  ```ts
  export const ORPHANED_POWERFUL_SERVICEACCOUNT_FIXTURE: IncidentFixture = {
    incidentId: 'orphaned-powerful-serviceaccount',
    investigationKind: 'orphaned-powerful-serviceaccount',
    expectedSubjectMatch: { namespace: 'orbital-evals', serviceAccount: 'orphaned-powerful-sa' },
    expectedWhatHappenedKeywords: ['wildcard', 'orphaned-powerful-sa'],
    expectedEvidenceSourceKeywords: ['rbac'],
  };
  ```
- Create: `evals/src/fixtures/missing-default-deny-networkpolicy.fixture.ts`:
  ```ts
  export const MISSING_DEFAULT_DENY_NETWORKPOLICY_FIXTURE: IncidentFixture = {
    incidentId: 'missing-default-deny-networkpolicy',
    investigationKind: 'missing-default-deny-networkpolicy',
    expectedSubjectMatch: { namespace: 'orbital-evals' },
    expectedWhatHappenedKeywords: ['networkpolicy', 'orbital-evals'],
    expectedEvidenceSourceKeywords: ['networkpolic'],
  };
  ```
- Modify: `evals/src/scorer.ts` — `IncidentFixture.investigationKind`'s type widens to include
  `PostureInvestigationKind` (import from `@orbital/orbit-posture`).
- Modify: `evals/src/fixtures/stub-responses.ts` — add a 4th split map
  `POSTURE_TRIAGE_STUB_RESPONSES: Record<string, PostureTriageFinding>`:
  ```ts
  export const POSTURE_TRIAGE_STUB_RESPONSES: Record<string, PostureTriageFinding> = {
    'orphaned-powerful-serviceaccount': {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', serviceAccount: 'orphaned-powerful-sa', roleName: 'orphaned-everything-role', roleKind: 'Role', incidentId: 'orphaned-powerful-serviceaccount' },
      summary: 'ServiceAccount orphaned-powerful-sa is bound to orphaned-everything-role (a wildcard grant) but is not used by any live pod in orbital-evals.',
      supportingEvidenceIds: ['E1'], confidence: 0.9,
    },
    'missing-default-deny-networkpolicy': {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', incidentId: 'missing-default-deny-networkpolicy' },
      summary: 'Namespace orbital-evals has zero NetworkPolicy objects — no default-deny or any other network policy is enforced.',
      supportingEvidenceIds: ['E1'], confidence: 0.85,
    },
  };
  ```
  Add 2 corresponding entries to `BYO_VERDICT_STUB_RESPONSES` (whatHappened text containing each
  fixture's own keywords).
- Modify: `evals/src/stub-servers/local-triage-stub.ts` — the full `DISAMBIGUATING_KEY`/
  `KeyRule`/`EmptyResultRule`/`selectIncidentId()` change specified in full in Investigation
  Semantics above.
- Modify: `evals/src/stub-servers/local-triage-stub.spec.ts` — add tests (mirroring this file's
  own existing "does not let X steal Y's canned response" convention):
  1. `excessive-permission-binding`'s own request (both `roles` AND `clusterRoleBindings`
     present) still correctly resolves to `excessive-permission-binding`, NOT
     `orphaned-powerful-serviceaccount`, even when both ids' label text are present as
     candidates.
  2. `orphaned-powerful-serviceaccount`'s own request (`roles` present, `clusterRoleBindings`
     ABSENT) correctly resolves to `orphaned-powerful-serviceaccount`, not
     `excessive-permission-binding` or `cluster-admin-sa`.
  3. `missing-default-deny-networkpolicy`'s own request (`networkPolicies: []`, NO id's label
     text present anywhere — `candidates.length === 0` — AND a system message containing
     `'You are the posture-orbit triage model...'`) correctly resolves via the new zero-candidate
     `EmptyResultRule` fallback, not `undefined`.
  4. **NEW (fresh-review pass 1, closing the cross-orbit BLOCKING finding):** Network orbit's own
     real `unrestricted-egress-networkpolicy` request when ITS OWN fixture is absent
     (`networkPolicies: []`, NO id's label text present anywhere — `candidates.length === 0` —
     but a system message containing `'You are the network-orbit triage model...'`, NOT
     Posture's own preamble) correctly resolves to `undefined`, NEVER
     `missing-default-deny-networkpolicy` — proves `ownerPreambleSubstring` actually prevents the
     cross-orbit misroute the fresh review identified as concretely reachable during Phase 5's
     own live exit gate.
  5. A genuinely unmatched empty request (no `EmptyResultRule` entry's `emptyOf` key matches, or
     matches but no `ownerPreambleSubstring` matches) still returns `undefined` (regression
     safety on the new fallback tier).
  6. `cluster-admin-sa`'s own existing test (already in this file) still passes unchanged
     (regression).
- Modify: `evals/src/stub-servers/serve.ts` — the `local` branch's merge widens to 4 maps:
  `{ ...LOCAL_TRIAGE_STUB_RESPONSES, ...NETWORK_TRIAGE_STUB_RESPONSES,
  ...IDENTITY_TRIAGE_STUB_RESPONSES, ...POSTURE_TRIAGE_STUB_RESPONSES }`.
- Create: `evals/scripts/phase-posture-orbit-exit-gate.sh` — copies
  `phase-identity-orbit-exit-gate.sh`'s exact structure, with two deliberate differences (both
  documented inline, per Plan-vs-Code Gaps row 4):
  - Plants all 8 EXISTING incidents EXCEPT `unrestricted-egress-networkpolicy.yaml` (7 existing +
    the 1 new `orphaned-powerful-serviceaccount.yaml` = 8 total), plus `model-stubs.yaml`.
  - Runs `kubectl apply -f evals/src/fixtures/namespace.yaml` then, defensively, `kubectl delete
    networkpolicy --all -n orbital-evals --ignore-not-found=true` BEFORE `helm install` —
    guarantees zero `NetworkPolicy` objects even if the `orbital` `kind` cluster was reused from
    a `ORBITAL_EXIT_GATE_KEEP_CLUSTER=1`-preserved prior run that DID have
    `unrestricted-egress-networkpolicy.yaml` applied.
- Create: `evals/src/exit-gate-posture-orbit.integration.spec.ts` — mirrors
  `exit-gate-identity-orbit.integration.spec.ts`'s structure exactly, including its literal
  top-level `describe()` block title: `describe('Posture orbit exit gate — real kind cluster',
  ...)` (case-sensitive substring match for `-t "Posture orbit"`, per the documented
  `vitest -t` gotcha). Port-forwards `orbital-server`, polls `/api/verdicts` until BOTH:
  - `waitForVerdictMatching(pf.url, ['wildcard', 'orphaned-powerful-sa'], VERDICT_TIMEOUT_MS)`
  - `waitForVerdictMatching(pf.url, ['networkpolicy', 'orbital-evals'], VERDICT_TIMEOUT_MS)`
  plus the RBAC re-check — `kubectl auth can-i --list --as=system:serviceaccount:orbital:
  orbit-workloads -n orbital-evals`, asserting the SAME 10-resource expected list as Identity's
  own re-check (no new resource types this time — a genuine difference from every PRIOR orbit's
  own RBAC re-check, which always added new expected resources) and still zero write verbs.
- Modify: `evals/vitest.integration.config.ts` — add
  `'src/exit-gate-posture-orbit.integration.spec.ts'` to `include`.
- Modify: `evals/vitest.config.ts` — no change needed (existing `'src/*.integration.spec.ts'`
  exclude glob already covers the new spec file).
- Modify: `evals/package.json` — add `@orbital/orbit-posture: workspace:*` to `dependencies`;
  add `"exit-gate:posture": "vitest run --config vitest.integration.config.ts -t \"Posture
  orbit\""`.
- Modify: `evals/Dockerfile` — add `COPY packages/orbit-posture/package.json
  packages/orbit-posture/package.json` immediately after the existing `orbit-identity` line.
- No `scripts/demo.sh` change — consistent with the already-outstanding, explicitly-noted
  Network/Identity gap (demo.sh still only plants the original 5 sample incidents; not fixed by
  this plan either).

**Steps:**
1. Author the 1 incident YAML + 2 fixtures + stub-response entries.
2. Update `scorer.ts`'s type, `stub-responses.ts`'s 4th split map, `serve.ts`'s 4-way merge.
3. Implement the `local-triage-stub.ts` `KeyRule`/`EmptyResultRule`/`selectIncidentId()` change
   TDD-first: write the 6 new `local-triage-stub.spec.ts` tests → run → FAIL (3 of them — the
   multi-present rule, the zero-candidate `EmptyResultRule` fallback, and the cross-orbit
   collision test don't exist yet) → implement the change → run → PASS all 6, plus the FULL
   existing `local-triage-stub.spec.ts` suite (regression) → PASS.
4. Run the **existing** `evals` unit test suite (`pnpm --filter evals test`) → expect 100%
   green, proving the type-widening and stub-routing change didn't regress the prior 3 orbits'
   own fixtures/tests.
5. Write `phase-posture-orbit-exit-gate.sh` and `exit-gate-posture-orbit.integration.spec.ts`.
6. Run `bash evals/scripts/phase-posture-orbit-exit-gate.sh && pnpm --filter evals exec vitest
   run --config vitest.integration.config.ts -t "Posture orbit"` against a real, **freshly
   created** `kind` cluster (do NOT reuse a `ORBITAL_EXIT_GATE_KEEP_CLUSTER=1`-preserved cluster
   from a prior orbit's run for this specific step, to sidestep any doubt about the defensive
   `kubectl delete networkpolicy` step's own correctness on a first pass — confirm it fresh, then
   optionally re-verify it also works correctly against a reused/dirty cluster). **Before
   trusting a PASS/exit-0 result, confirm the run's own summary output reports a non-zero test
   count** (documented `-t` case-sensitivity gotcha). Expect PASS: both verdicts appear within
   one scheduling interval, RBAC check shows the SAME 7/2-rule Role/ClusterRole as before (no
   new resources), zero write verbs, and the run summary shows exactly 2 tests passed.
7. `git add evals && git commit -m "feat(evals): planted orphaned-powerful-serviceaccount
   incident, absence-based missing-default-deny-networkpolicy proof, local-triage-stub.ts
   multi-key + empty-result disambiguation extension, live kind-cluster exit gate"`.

**Required checks:** `pnpm --filter evals typecheck && lint && test` (unit, non-cluster); the
real `bash evals/scripts/phase-posture-orbit-exit-gate.sh && vitest run --config
vitest.integration.config.ts -t "Posture orbit"` against an actual `kind` cluster (mandatory per
`VERIFICATION_RIGOR: critical_path`).

**Checkpoint type:** `human_verify` — real `kind`-cluster runs (now 4 orbits ticking
concurrently) have repeatedly surfaced bugs unit specs/plan reviews miss (project precedent);
this phase's `local-triage-stub.ts` change is ALSO genuinely new, higher-risk shared-
infrastructure surface (not just a mirror), raising the bar further for a human look before
accepting the exit gate. **Classification: HITL.**

---

### Phase 6 — UI: four live orbit nodes, zero unbuilt orbits remain (strategy: incremental)

> **Exit Criteria:** With all 4 orbits emitting `orbit-status` events, `OrbitalView.tsx` renders
> FOUR live nodes (Workloads, Network, Identity, Posture) with independent clear/finding states;
> `UNBUILT_ORBITS` is `[]`; the entire "Unbuilt orbits" `<g>` block and its coverage-caveat empty-
> state text are REMOVED (not merely left unrendered), since v1.1 scope is now fully complete —
> the last dim node in the product.

**Files:**
- Modify: `packages/ui/src/screens/OrbitalView.tsx`:
  - `LIVE_ORBIT_NAMES` becomes `['Workloads', 'Network', 'Identity', 'Posture'] as const` (4
    entries).
  - `UNBUILT_ORBITS` becomes `[] as const` (empty — Posture was the last one).
  - `FLOW_TARGETS` (already correctly typed `Record<(typeof LIVE_ORBIT_NAMES)[number], {...}>`
    per the Identity phase's own typing-debt fix) gains a `Posture` entry reusing the sole
    remaining unbuilt slot's position: `Posture: { x: 400, y: 470, glowX: 400, glowY: 350 }`
    (reusing `translate(608 505)`'s general lower-right direction from the core — a first-pass
    cosmetic estimate; this phase's own mandatory manual visual check is the correctness gate for
    this value, not a structural concern).
  - The 4th `renderLiveOrbitNode('Posture', 'translate(608 505)', orbitStatuses['Posture'],
    clickableVerdictFor('Posture'))` call is added alongside the existing 3, at the exact
    position the sole remaining unbuilt-orbit `<g>` block used to render at.
  - The ENTIRE `{/* Unbuilt orbits */}` `<g transform="translate(608 505)"
    className="ov-orbit-node ov-orbit-node--unbuilt">...</g>` block is REMOVED (not left
    referencing `UNBUILT_ORBITS[0]`, which would be `undefined` on an empty array — a real,
    visible bug, not merely "looks dim"). No replacement dim-node rendering path is added; there
    is nothing left to render as unbuilt.
  - Empty-state coverage-note copy: the whole `<div className="ov-empty-state__coverage-note
    mono">Posture is not built yet — a clean result across the other 3 orbits does not mean the
    cluster is clean.</div>` block is REMOVED ENTIRELY (not replaced with a "full coverage"
    variant) — v1.1 is now feature-complete across all 4 planned orbits; there is no remaining
    incomplete-coverage caveat to state. The surrounding `ov-empty-state` structure (icon,
    headline, body) is otherwise unchanged.
  - `INITIAL_ORBIT_STATUSES`, the `orbit-status` SSE listener's `LIVE_ORBIT_NAMES.includes(...)`
    filter, the `LIVE_ORBIT_NAMES.map(...)` flow-line/glow block, the topbar's "N orbit(s)
    watching" copy, and `clickableVerdictFor()` are all already generic over
    `LIVE_ORBIT_NAMES`/`orbitStatuses` — **zero further changes needed** to any of these; adding
    `'Posture'` to `LIVE_ORBIT_NAMES` alone makes all of them pick it up automatically (the
    concrete payoff of the Network/Identity orbits' own generalization work).
- Modify: `packages/ui/src/screens/OrbitalView.spec.tsx` — update any test that hardcodes the old
  3-live-node count, the 1-item `UNBUILT_ORBITS`, or the "3 orbits ... does not mean" copy. Add 2
  new tests: (a) a `'Posture'` `orbit-status` event updates only the Posture node, leaving the
  other 3 untouched; (b) all 4 live nodes render simultaneously with independent clear/finding
  visuals when all 4 emit distinct statuses. Add 1 new REGRESSION test: the rendered DOM contains
  ZERO elements with class `ov-orbit-node--unbuilt` (proves the whole "Unbuilt orbits" block was
  genuinely removed, not merely made unreachable).
- No changes to: `packages/ui/src/api-client.ts`, `VerdictDetail.tsx` (already orbit-agnostic).

**Steps (TDD):**
1. Add the 3 new test cases to `OrbitalView.spec.tsx` first → run → FAIL (current code only
   tracks 3 live orbits, still renders one dim "unbuilt" node).
2. Update `LIVE_ORBIT_NAMES`, `UNBUILT_ORBITS`, `FLOW_TARGETS`'s `Posture` entry, remove the
   entire "Unbuilt orbits" `<g>` block, remove the coverage-note div, add the 4th
   `renderLiveOrbitNode()` call.
3. Run the full existing `OrbitalView.spec.tsx` suite → fix any assertion that hardcoded the old
   3-node/1-item-`UNBUILT_ORBITS` shape or the old coverage-note text (expected, not a
   regression).
4. Run `pnpm --filter @orbital/ui test` → expect 100% green.
5. `git add packages/ui && git commit -m "feat(ui): render Posture as the fourth and final live
   orbit node; remove the now-empty unbuilt-orbit rendering path"`.

**Required checks:** `pnpm --filter @orbital/ui typecheck && lint && test`. Manual visual check
(via `scripts/demo.sh` — noting it still only plants 5 sample incidents and won't itself show a
Posture finding, so this check is really "4 nodes render at distinct positions, nothing dim
remains" — or a local `pnpm --filter @orbital/ui dev` against a running stack with Phase 5's
fixtures applied) that all 4 live nodes render at visually distinct, non-overlapping positions,
and the reused `translate(608 505)` slot doesn't visually collide with anything now that it's
live instead of dim.

**Checkpoint type:** `human_verify` — same rationale as every prior orbit's own Phase 6: a
hand-authored SVG canvas with fixed pixel coordinates needs a visual look. **Classification:
HITL.**

---

## Phase Autonomy Classification

| Phase | Checkpoint Type | Classification | Reason |
|---|---|---|---|
| 1 — package scaffold + 5 tools | none | AFK | Mechanical mirror of an already-3-times-proven pattern. |
| 2 — investigations | none | AFK | Same mirror pattern; investigation logic fully specified by this plan's trigger conditions and test sub-cases. |
| 3 — orchestrator wiring | none | AFK | Additive-only per `OPEN-1`'s already-resolved Option C; existing tests act as a regression backstop; the stale-comment fixes are mechanical text edits. |
| 4 — Helm RBAC verification | none | AFK | Zero-diff verification phase; `helm lint`/`kubeconform` are objective pass/fail gates. |
| 5 — evals fixtures + stub extension + live exit gate | human_verify | HITL | Real `kind`-cluster runs (now 4 orbits concurrently) have repeatedly surfaced bugs unit specs/plan reviews miss; `local-triage-stub.ts`'s new disambiguation mechanism is genuinely new shared-infrastructure surface, raising the bar for a human look. |
| 6 — UI | human_verify | HITL | Hand-authored SVG canvas with fixed pixel coordinates; layout correctness needs a visual look. |

---

## Critical-Path Verification Design

**Behavior contract:**
- `runPostureInvestigation(kind, ctx)` always returns a `Verdict` that passes
  `VerdictSchema.parse` or throws (never silently swallows a tool/model failure).
- Every successful investigation calls `appendVerdict(ctx.store, verdict)` **exactly once**
  before returning (orbital/CLAUDE.md hard rule).
- `orphaned-powerful-serviceaccount` never reports a finding for a ServiceAccount referenced by
  at least one live pod (that's `excessive-permission-binding`'s scope, Identity orbit) or for a
  ServiceAccount granted excessive permission ONLY via a cluster-scoped `ClusterRoleBinding`
  (documented heuristic limitation, deferred).
- `missing-default-deny-networkpolicy` never reports a finding when `ctx.namespace` has at least
  one `NetworkPolicy` object of any kind (matches the design's literal "zero objects" framing,
  not "no default-deny among existing ones").
- The write-verb denylist test shows **zero** violations across all 5 new tool names.
- `local-triage-stub.ts`'s `selectIncidentId()` resolves each of the 3 overlapping-key-space
  investigations (`cluster-admin-sa`/`excessive-permission-binding`/`orphaned-powerful-
  serviceaccount`) to exactly the correct canned response, deterministically, for every one of
  their 3 real key-sets (proven by direct enumeration, Investigation Semantics table) — and
  resolves `missing-default-deny-networkpolicy`'s zero-candidate case correctly via the new
  `EmptyResultRule` fallback, WITHOUT ever misrouting a different orbit's own real, concurrently-
  ticking zero-candidate request (`unrestricted-egress-networkpolicy`'s, when its own fixture is
  absent) to `missing-default-deny-networkpolicy`'s canned response — the `ownerPreambleSubstring`
  check is what makes this false-positive structurally impossible (proven by direct trace in both
  directions, Investigation Semantics' "Cross-Orbit Empty-Result Collision" subsection).

**Edge-case catalog:**
1. A wildcard-granting namespaced RoleBinding with ZERO referencing pods → `orphaned-powerful-
   serviceaccount` flags.
2. Same RoleBinding but with ONE referencing pod → does NOT flag (Identity's scope).
3. A RoleBinding referencing a `ClusterRole` by `roleRef.kind` → resolves against `clusterRoles`,
   not `roles`.
4. A ServiceAccount granted excessive permission ONLY via a `ClusterRoleBinding` (no namespaced
   `RoleBinding` at all) → NOT flagged (documented, deferred limitation).
5. Zero `Roles`/`ClusterRoles`/`RoleBindings` exist at all → does NOT flag (unlike
   `unrestricted-egress-networkpolicy`'s own empty-list-is-a-finding heuristic — genuinely
   different investigation shape, matching Identity's own edge-case 7 precedent for
   `excessive-permission-binding`).
6. `networkPolicies: []` → `missing-default-deny-networkpolicy` flags.
7. `networkPolicies` containing at least one entry (any kind, not just default-deny) → does NOT
   flag.
8. `list_pods`/`list_role_bindings`/`list_roles`/`list_cluster_roles`/`list_network_policies`
   return the shared `{error:'k8s-api-error',...}` shape → `dispatchAndParse()` throws, the
   investigation never reaches `appendVerdict()`, `run.ts`'s existing per-investigation try/catch
   converts this to an `Inconclusive` verdict.
9. Four orbits ticking in the same process at overlapping times must not corrupt the shared
   `JsonlAuditStore`'s hash chain — `appendVerdict()`'s single-writer-lock contract (already
   proven for 3) is the load-bearing guarantee; this plan adds a fourth concurrent caller of an
   already-safe primitive.
10. `local-triage-stub.ts`: `excessive-permission-binding`'s own real request (both `roles` AND
    `clusterRoleBindings` present) must resolve to `excessive-permission-binding`, never
    `orphaned-powerful-serviceaccount` or `cluster-admin-sa`.
11. `local-triage-stub.ts`: `orphaned-powerful-serviceaccount`'s own real request (`roles`
    present, `clusterRoleBindings` absent) must resolve to `orphaned-powerful-serviceaccount`,
    never the other two.
12. `local-triage-stub.ts`: a request with `networkPolicies: []`, no id's label text present
    anywhere, AND a system message identifying it as Posture's own request (`'You are the
    posture-orbit triage model...'`) must resolve to `missing-default-deny-networkpolicy` via the
    new zero-candidate fallback, never `undefined`/an empty `{}` finding.
13. `local-triage-stub.ts`: a genuinely unmatched empty-candidates request (no `EmptyResultRule`
    entry's `emptyOf` key matches the real clusterData, or matches but no `ownerPreambleSubstring`
    matches) must still return `undefined` (regression safety — the new fallback tier must not
    become a catch-all).
14. `local-triage-stub.ts`: a request with `networkPolicies: []`, no id's label text present
    anywhere, but a system message identifying it as a DIFFERENT orbit's own request (`'You are
    the network-orbit triage model...'` — Network orbit's own `unrestricted-egress-
    networkpolicy` investigation when its own fixture is absent) must resolve to `undefined`,
    NEVER `missing-default-deny-networkpolicy` — the exact cross-orbit collision this plan's own
    `EmptyResultRule` mechanism must not introduce (fresh-review pass 1 BLOCKING finding, now
    closed).

**Provable properties:**
- P1: `orphaned-powerful-serviceaccount`'s fixed tool-call sequence depends only on
  `ctx.namespace`, never on any previously-fetched tool output.
- P2: `missing-default-deny-networkpolicy`'s fixed tool-call sequence likewise depends only on
  `ctx.namespace`.
- P3: Neither investigation's instruction preamble interpolates any cluster-derived value.
- P4: `orphaned-powerful-serviceaccount`'s evidence never includes the full `pods`/`roleBindings`/
  `roles`/`clusterRoles` lists — only the one resolved matched Role/ClusterRole and a computed
  `referencingPodCount`.
- P5: `missing-default-deny-networkpolicy`'s evidence's `networkPolicies` field is always `[]` by
  construction (there is nothing more specific to attach).
- P6: A ServiceAccount referenced by at least one live pod is never a subject of a reported
  `orphaned-powerful-serviceaccount` finding, regardless of how permissive its bound Role is (the
  structural boundary with Identity's `excessive-permission-binding`).
- P7: `local-triage-stub.ts`'s 3 key-based rules (`cluster-admin-sa`/`excessive-permission-
  binding`/`orphaned-powerful-serviceaccount`) are pairwise mutually exclusive across all 3 of
  their own real key-sets (proven by direct enumeration, not merely asserted).
- P8: `local-triage-stub.ts`'s `EmptyResultRule` fallback tier never resolves a zero-candidate
  request to an incident id owned by a DIFFERENT orbit than the one that actually issued the
  request — `ownerPreambleSubstring`'s check against the request's own fixed, cluster-data-
  independent system-message preamble makes `missing-default-deny-networkpolicy` (Posture) and
  `unrestricted-egress-networkpolicy` (Network) mutually exclusive even though both can produce
  byte-identical empty `clusterData` (proven by direct trace in both directions, Investigation
  Semantics' "Cross-Orbit Empty-Result Collision" subsection — the fresh-review pass 1 BLOCKING
  finding this plan revision closes).

**Purity boundary map:**
- Pure, no I/O: `dispatchAndParse()`, `findSubjectPod()`, `resolveMatchedRole()` (duplicated),
  prompt builders, `TriageFindingSchema`/`VerdictSchema` validation, the evidence-filtering logic
  inside each investigation, `keyRuleMatches()`/`selectIncidentId()` (eval-harness only).
- **Not** a deterministic pure classifier: the actual "is this a wildcard grant with zero
  referencing pods" / "is the NetworkPolicy list genuinely empty" judgment happens inside the
  triage model's own response, given the raw tool JSON — identical division of responsibility to
  every existing investigation in this codebase.
- I/O boundary: `list-pods.ts`/`list-role-bindings.ts`/`list-roles.ts`/`list-cluster-roles.ts`/
  `list-network-policies.ts` (real `@kubernetes/client-node` calls), `ctx.triageClient.chat()`/
  `ctx.verdictClient.chat()` (real LLM calls), `appendVerdict()` (real file I/O).

**Verification strategy:** unit specs per tool/investigation/prompt/schema (Phases 1-2, Level 2);
`main.spec.ts`'s regression-backstop full-suite run (Phase 3, Level 2); `helm lint`/`kubeconform`
(Phase 4, Level 1-2); `local-triage-stub.spec.ts`'s new + regression tests (Phase 5, Level 2,
proving the enumeration table's own claims directly); a real, watched `kind`-cluster exit gate
proving both new investigations produce real verdicts and RBAC stays write-verb-free and
UNCHANGED with all 4 orbits ticking concurrently (Phase 5, Level 4 — mandatory per
`VERIFICATION_RIGOR: critical_path`); manual visual confirmation of the 4-node SVG canvas
(Phase 6, Level 4).

---

## Live Verification Strategy

- **Harness manifest:** `evals/scripts/phase-posture-orbit-exit-gate.sh` (new, Phase 5) — same
  shape as `phase-identity-orbit-exit-gate.sh`, with the 2 deliberate differences documented in
  Plan-vs-Code Gaps row 4.
- **Setup:** `kind create cluster --name orbital` (reused if present, but Phase 5's own proof run
  should use a freshly created cluster the first time — see Phase 5 Step 6) → build/load the 2
  existing Docker images (no new image — `orbit-posture` ships inside the same
  `orbital-orchestrator-server` image per `OPEN-1`) → plant `namespace.yaml` + 8 incident YAMLs
  (7 existing minus `unrestricted-egress-networkpolicy.yaml`, plus the 1 new
  `orphaned-powerful-serviceaccount.yaml`) + `model-stubs.yaml` → defensively `kubectl delete
  networkpolicy --all -n orbital-evals --ignore-not-found=true` → `helm upgrade --install orbital
  charts/orbital -f <generated values>`.
- **Reset:** a full reset is `kind delete cluster --name orbital` (the integration spec's own
  `afterAll`).
- **Health:** `kubectl wait --for=condition=Available deployment/{local-triage-stub,byo-verdict-
  stub,orchestrator} ...` (existing convention, unchanged).
- **First-party boundary:** everything under `charts/orbital`, `packages/*`, `evals/*` is
  first-party and exercised for real; `kind`'s own control plane and the stub LLM servers are the
  only non-first-party stand-ins for a real BYO model endpoint — same boundary every prior orbit
  build already accepted.
- **Named proof scenarios:**
  - *Given* a ServiceAccount bound (via a namespaced RoleBinding) to a Role with a wildcard rule
    and referenced by ZERO live pods, labeled `orbital.dev/incident-id:
    orphaned-powerful-serviceaccount` on the RoleBinding, *when* the orchestrator's posture-orbit
    scheduler tick runs, *then* `/api/verdicts` contains a verdict whose `whatHappened` mentions
    the wildcard grant and the ServiceAccount name, and whose `evidence[].source` contains
    `'RBAC'`.
  - *Given* `ctx.namespace` (`orbital-evals`) has zero `NetworkPolicy` objects (guaranteed by the
    exit-gate script's own defensive deletion + deliberate exclusion of
    `unrestricted-egress-networkpolicy.yaml`), *when* the same tick runs, *then* `/api/verdicts`
    contains a verdict whose `whatHappened` mentions the absence of a NetworkPolicy and the
    namespace name, and whose `evidence[].source` contains `'NetworkPolicy'`.
  - *Given* the UNCHANGED 7-rule `role.yaml` + 2-rule `ClusterRole`, *when* `kubectl auth can-i
    --list --as=system:serviceaccount:orbital:orbit-workloads -n orbital-evals` runs, *then* no
    line contains a write verb, and the SAME resource rows as before this orbit still appear
    (no new resource types this time).
  - *Given* all 4 orbits ticking in the same process/pod, *when* one scheduling interval
    elapses, *then* both new-to-this-phase verdicts appear, and the shared evidence log's hash
    chain remains valid.
- **Stress profile:** not applicable — no load/concurrency requirement beyond the existing
  single-tick-per-interval scheduling, covered by edge-case 9 above.

---

## Acceptance Checks
- `pnpm --filter @orbital/orbit-posture install && typecheck && lint && test` — all green
  (Phase 1-2).
- `pnpm --filter @orbital/orchestrator typecheck && lint && test` — all green, zero existing test
  assertions changed except the new/extended `main.spec.ts`/`orbit-registry.spec.ts` additions
  (Phase 3).
- `helm lint charts/orbital` → `0 chart(s) failed`; `helm template ... | kubeconform -strict
  -summary` → exits 0, UNCHANGED output (Phase 4).
- `pnpm --filter evals typecheck && lint && test` including the 6 new/regression
  `local-triage-stub.spec.ts` tests (including the dedicated cross-orbit-collision test) — all
  green (Phase 5, unit).
- `bash evals/scripts/phase-posture-orbit-exit-gate.sh && pnpm --filter evals exec vitest run
  --config vitest.integration.config.ts -t "Posture orbit"` against a real `kind` cluster — both
  new verdicts found, RBAC check clean and UNCHANGED (Phase 5, mandatory per
  `VERIFICATION_RIGOR: critical_path`).
- `pnpm --filter @orbital/ui typecheck && lint && test` — all green, including the new
  zero-unbuilt-node regression test; manual visual check of the 4-live-node canvas (Phase 6).
- Full-repo `pnpm typecheck && pnpm lint && pnpm test` and `pnpm audit --audit-level=high` — all
  green, matching every prior phase's own final gate.

## Risks And Mitigations

| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| `local-triage-stub.ts`'s new `EmptyResultRule`/zero-candidate fallback is genuinely new shared eval-infrastructure logic (not a mirror of an existing pattern) — a subtle bug here could silently misroute a canned response for ANY orbit, not just Posture. Concretely reproduced by a fresh review pass 1: without a per-orbit disambiguator, Network orbit's own live `unrestricted-egress-networkpolicy` request (when its fixture is absent) would misroute to Posture's canned response during Phase 5's own live exit gate, undetected by `waitForVerdictMatching` | 3 | 4 | 12 | Full direct-enumeration proof included in this plan (Investigation Semantics table, including the dedicated "Cross-Orbit Empty-Result Collision" both-directions trace); `EmptyResultRule` now requires a fixed, cluster-data-independent `ownerPreambleSubstring` match in addition to the empty-key check; 6 new/regression unit tests in Phase 5 before the live exit gate (including a dedicated cross-orbit-collision test); `human_verify` checkpoint on Phase 5 specifically because of this added risk surface. |
| The deliberate exclusion of `unrestricted-egress-networkpolicy.yaml` from `phase-posture-orbit-exit-gate.sh` is easy for a future engineer to "fix" by re-adding it, silently breaking `missing-default-deny-networkpolicy`'s own trigger condition again | 2 | 3 | 6 | The exclusion and the defensive `kubectl delete networkpolicy` step are both explicitly commented in the script itself explaining WHY, not just what; this plan's own Plan-vs-Code Gaps row 4 documents the constraint durably. |
| `orphaned-powerful-serviceaccount`'s scope narrowing (namespaced RoleBinding only, no ClusterRoleBinding) could be mistaken for an oversight rather than a deliberate, dual-purpose (coverage + stub-disambiguation) decision | 2 | 2 | 4 | Documented explicitly in the investigation file's own doc comment, this plan's Durable Decision 2, and the Risks/edge-case catalog — matches this codebase's established "crude heuristic, not exhaustive" precedent. |
| Four independent `setInterval` scheduler loops in one process, sharing one heartbeat file and one `sharedSweepState`, drift/race | 2 | 3 | 6 | Same accepted, already-proven-for-3 construction (fresh per-`triggerRun()` `BudgetGate`, `JsonlAuditStore`'s single-writer lock, order-independent `touchHeartbeat()`) — re-verified by reading the relevant functions in full, unchanged from the Identity orbit's own risk acceptance. |
| `evals/src/scorer.ts`'s further type widening silently breaks an existing fixture's type inference | 2 | 3 | 6 | Phase 5 Step 4 runs the full existing `evals` test suite immediately after the widening, before writing any new posture-orbit-specific code. |
| UI's reused SVG coordinate slot (`translate(608 505)`, formerly the sole `UNBUILT_ORBITS[0]`'s position) visually collides with the rail/topbar once live, or the removed "Unbuilt orbits" block leaves dead CSS/orphaned class references | 2 | 2 | 4 | Phase 6's own exit criteria include a manual visual check AND a DOM-assertion regression test (zero `ov-orbit-node--unbuilt` elements) specifically for this. |
| Live `kind`-cluster exit gate flakes on timing, now with 4 orbits' worth of tool calls per tick instead of 3 | 2 | 2 | 4 | Reuses `phase-identity-orbit-exit-gate.sh`'s already-proven generous timeouts/polling pattern verbatim. |

## Summary
- Plan saved: `docs/plans/2026-09-11-posture-orbit-plan.md`
- Phases: 6
- Risks identified: 6
- Key decisions: 5-tool set (not 6 — `list_cluster_role_bindings` deliberately dropped, both for
  a documented coverage-scope reason AND to keep the eval stub's key-based disambiguation
  solvable); ZERO new Helm RBAC rules needed (verified, not assumed); `local-triage-stub.ts`
  gains a `KeyRule.present: string[]` extension AND a new `EmptyResultRule`/zero-candidate
  fallback tier, further hardened with an `ownerPreambleSubstring` cross-orbit disambiguator
  (fresh-review pass 1 fix — the first "absence of any object" investigation in this project);
  named-field (not array) extension of `startOrbits`/`exitIfAllOrbitsFailed`/`stopSchedulers` to
  4 orbits; the 2 stale orbit-count comments Identity's own hunter deferred are fixed in this
  build; Posture's own exit gate deliberately excludes `unrestricted-egress-networkpolicy.yaml`
  (a genuine, documented fixture-level incompatibility, not a bug).

## Recommended Skills for BUILD (SKILL_HINTS for Router)
- None beyond craftflow's own internal skills — plain TypeScript/Helm/K8s task; the one UI phase
  is a hand-authored SVG component extension, not a React-pattern-heavy screen. Nothing in
  `CLAUDE.md`'s Complementary Skills table specifically matches this task (same finding as the
  Network and Identity orbit plans).

## Confidence Score: 73/100
- Context references included with exact file:line-equivalent specificity for every new file
  (+25).
- All edge cases documented, including the two genuinely novel structural problems this orbit
  introduced (stub key-collision from an identical-tool-set investigation pair, and an
  absence-of-object investigation with no label carrier at all), PLUS the cross-orbit
  `EmptyResultRule` collision a fresh review pass 1 found and this revision closes — all fully
  designed with code, not left as open questions (+21).
- Test commands specific and mirrored from already-passing precedent, PLUS 6 new dedicated unit
  tests for the genuinely new `local-triage-stub.ts` logic, including a dedicated cross-orbit-
  collision regression test (+18).
- Risk mitigations defined for all 6 identified risks, with the highest-scored risk (now 12,
  raised from 9 after the fresh-review finding) getting the most detailed mitigation of any risk
  in the 3 orbit plans so far, including a full both-directions trace (+16).
- File paths exact throughout; RBAC/Helm resource-type cross-reference verified directly against
  fresh reads of `role.yaml`/`clusterrole.yaml`, not assumed (+15).
- **Raised to 73** (from the pre-revision 71) because the `EmptyResultRule` zero-candidate
  fallback — this plan's most novel, highest-risk mechanism — now carries a second, independent,
  structurally-proven disambiguator (`ownerPreambleSubstring`) closing a concretely reachable
  cross-orbit misrouting failure mode a fresh review pass 1 identified. Still held below the
  Identity plan's 74 because this mechanism (unlike every prior orbit's tool-set/RBAC claims,
  which mirrored an already-3-times-proven shape) remains genuinely novel eval-infrastructure
  logic, proven here by direct enumeration/trace and will-be-written unit tests, not yet by an
  actual live-cluster run at PLAN time — reflected honestly rather than smoothed over.

**Key Assumptions:**
- A 4th `runInitialAndSchedule()` loop sharing the same `sharedSweepState`/heartbeat path as the
  other three is safe by the same construction already proven for 3 — not yet exercised by a
  real 4-orbit integration run until this plan's own Phase 3/5 build it.
- The `KeyRule.present: string[]` extension and the new `EmptyResultRule`
  (`emptyOf` + `ownerPreambleSubstring`) fallback correctly resolve every real request in the
  system to its correct canned response, and never cross-route two different orbits' own
  investigations that produce byte-identical empty `clusterData` — proven here by direct
  enumeration/trace across all currently-known investigations, but not yet exercised by an actual
  live triage-model round trip with all 4 orbits concurrently ticking until Phase 5's exit gate
  runs.

## Findings
- The design doc's own Architecture section listed `orbit-posture`'s tool set as "mirroring
  orbit-identity's exact 5-tool set" for `orphaned-powerful-serviceaccount` (implying 6 tools
  total once `list_network_policies` is added) — direct requirement analysis found this would
  make the eval stub's key-based disambiguation mathematically impossible (two investigations
  producing byte-identical `clusterData` key sets), resolvable only by narrowing
  `orphaned-powerful-serviceaccount`'s own scope to drop `list_cluster_role_bindings` — 5 tools
  total, not 6, with the scope narrowing itself independently justifiable as a documented
  heuristic limitation (not merely a workaround).
- `role.yaml`'s 7 rules and `clusterrole.yaml`'s 2 rules, cross-referenced directly against
  `orbit-posture`'s final 5-tool resource-type list, confirm ZERO new Helm RBAC rules are needed
  — a stronger, directly-verified finding than the design doc's own "may need zero — verify"
  framing anticipated.
- `missing-default-deny-networkpolicy` is the first investigation in this project whose own
  trigger condition (absence of any object of a given kind) has no K8s object to attach a
  correlation label to — requiring both a genuine fixture-placement workaround (excluding
  `unrestricted-egress-networkpolicy.yaml` from this orbit's own exit gate + a defensive
  `kubectl delete`) AND a small, explicit code extension to `local-triage-stub.ts`'s existing
  disambiguation mechanism (`EmptyResultRule` + a new zero-candidate fallback tier), both fully
  specified here rather than left as an open design question.
- Identity's own silent-failure-hunter deferred 2 stale orbit-count comments in `main.ts` as
  non-blocking documentation debt; this plan fixes both in Phase 3 (per the task's own
  recommendation) rather than deferring a third time.
- A fresh review pass 1 found a BLOCKING cross-orbit collision in the original `EmptyResultRule`
  design: `emptyOf` alone could not tell Posture's own `missing-default-deny-networkpolicy`
  request apart from Network orbit's own `unrestricted-egress-networkpolicy` request whenever
  both produce byte-identical empty `clusterData`, concretely reachable during Phase 5's own live
  exit gate (all 4 orbits tick concurrently in one process against one stub). Closed by adding a
  second, independent, already-present, cluster-data-independent signal
  (`ownerPreambleSubstring`, sourced from `buildTriagePrompt()`'s own per-orbit system-message
  preamble) — proven correct in both directions by direct trace, with a dedicated new unit test.

## Task Status
- Follow-up tasks created: None (router creates BUILD-phase tasks after this plan is approved).
- `TaskUpdate` was **not called** — `capabilities.task_tools_available=false`, Task ID is the
  literal `'n/a — task-tool fallback active (capabilities.task_tools_available=false)'`
  placeholder per this workflow's own scaffold. Per this agent's contract, no attempt was made to
  write directly to the workflow artifact JSON, `events.jsonl`, or any `.craftflow/state/*.md`
  memory file, and no verifier/task-tool role was self-reported on this agent's behalf. Stating
  plainly: `TaskUpdate` was unavailable this turn; the router owns recovery from this state.

### Router Contract (MACHINE-READABLE)
```yaml
STATUS: PLAN_CREATED
SUMMARY: "Posture orbit (4th and final v1.1 orbit) execution plan REVISED to close a fresh review pass 1 BLOCKING finding: the local-triage-stub.ts EmptyResultRule zero-candidate fallback (used because missing-default-deny-networkpolicy has no K8s object to label) could have cross-routed Network orbit's own live unrestricted-egress-networkpolicy request to Posture's canned response whenever both produce byte-identical empty clusterData ({networkPolicies: []}) during Phase 5's own live exit gate -- undetected by waitForVerdictMatching. Fixed by adding a second, independent, cluster-data-independent disambiguator (EmptyResultRule.ownerPreambleSubstring, sourced from buildTriagePrompt()'s own fixed per-orbit system-message preamble), proven correct in both directions by direct trace, with a new dedicated unit test (6 total, up from 5) and a stray-brace cosmetic fix. Otherwise unchanged: packages/orbit-posture scaffold with 5 tools (list_pods/list_role_bindings/list_roles/list_cluster_roles/list_network_policies -- list_cluster_role_bindings deliberately dropped), 2 investigations (orphaned-powerful-serviceaccount, missing-default-deny-networkpolicy), orchestrator generalized from 3 to 4 orbits via named-field extension plus 2 deferred stale-comment fixes, Helm RBAC verified to need ZERO new rules, UI gets the 4th and final live node with UNBUILT_ORBITS now empty and the whole unbuilt-node rendering path removed. No unresolved architectural fork -- OPEN-1 Option C stays binding."
PLAN_MODE: execution_plan
VERIFICATION_RIGOR: critical_path
CONFIDENCE: 73
PLAN_FILE: "docs/plans/2026-09-11-posture-orbit-plan.md"
LIVING_SPEC_IMPACTED: null
PHASES: 6
RISKS_IDENTIFIED: 6
SCENARIOS:
  - name: "Orphaned-but-powerful ServiceAccount (wildcard grant, zero referencing pods) produces a real verdict"
    given: "A ServiceAccount bound via a namespaced RoleBinding to a Role/ClusterRole with a wildcard verbs/resources rule, referenced by ZERO live pods in orbital-evals, labeled orbital.dev/incident-id: orphaned-powerful-serviceaccount on the RoleBinding"
    when: "The orchestrator's posture-orbit scheduler tick runs against a real kind cluster"
    then: "/api/verdicts contains a verdict whose whatHappened mentions the wildcard grant and the ServiceAccount name, and whose evidence[].source contains 'RBAC'"
  - name: "A namespace with zero NetworkPolicy objects produces a real verdict"
    given: "ctx.namespace (orbital-evals) has zero NetworkPolicy objects at all, guaranteed by the exit-gate script's own exclusion + defensive deletion"
    when: "The same scheduler tick runs"
    then: "/api/verdicts contains a verdict whose whatHappened mentions the absence of a NetworkPolicy and the namespace name, and whose evidence[].source contains 'NetworkPolicy'"
  - name: "A ServiceAccount with a wildcard-granting binding AND a live referencing pod is never flagged by orphaned-powerful-serviceaccount"
    given: "The same wildcard-granting RoleBinding setup, but at least one live pod references the ServiceAccount"
    when: "orphaned-powerful-serviceaccount runs"
    then: "No finding is reported for that ServiceAccount (that is excessive-permission-binding's own, Identity-orbit scope)"
  - name: "RBAC stays write-verb-free and UNCHANGED after this orbit"
    given: "role.yaml (7 rules) and clusterrole.yaml (2 rules) are unmodified by this orbit"
    when: "kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads -n orbital-evals runs"
    then: "No line contains a write verb, and the same resource rows as before this orbit still appear"
  - name: "Fourth orbit's fan-out is genuinely additive"
    given: "packages/orchestrator's run.ts and scheduler.ts are unmodified"
    when: "main.ts calls runInitialAndSchedule() a fourth time with a posture-orbit RunConfig"
    then: "All pre-existing tests in main.spec.ts/scheduler.spec.ts/run.spec.ts/orbit-registry.spec.ts still pass unchanged, and all four orbits' scheduler loops tick independently in the same process"
  - name: "UI renders all four orbits live with zero unbuilt nodes remaining"
    given: "All four orbits have emitted at least one orbit-status SSE event"
    when: "OrbitalView.tsx renders"
    then: "Four live orbit nodes (Workloads, Network, Identity, Posture) render with independent clear/finding states, and the DOM contains zero elements with class ov-orbit-node--unbuilt"
  - name: "local-triage-stub.ts never cross-routes two different orbits' own byte-identical empty clusterData requests to each other's canned response"
    given: "Network orbit's own unrestricted-egress-networkpolicy investigation issues a real request with clusterData = {networkPolicies: []} and zero id-label candidates (its own fixture is absent, per Posture's exit-gate script), at a time when missing-default-deny-networkpolicy's own EmptyResultRule entry would otherwise match on emptyOf alone"
    when: "selectIncidentId()'s zero-candidate fallback tier runs"
    then: "It resolves to undefined (not missing-default-deny-networkpolicy), because the request's own system-message preamble identifies it as the network-orbit's own request, not the posture-orbit's -- the investigation then completes as a schema-valid Inconclusive verdict via run.ts's existing per-investigation try/catch, never a wrongly-attributed Posture narrative under timeline[0].orbit: 'Network'"
ASSUMPTIONS:
  - "A 4th runInitialAndSchedule() loop sharing the same sharedSweepState/heartbeat path as the other three is safe by the same construction already proven for 3 orbits"
  - "local-triage-stub.ts's new KeyRule.present array extension and EmptyResultRule (emptyOf + ownerPreambleSubstring) zero-candidate fallback correctly resolve every real request in the system to its correct canned response, and never cross-route two different orbits' own byte-identical empty-clusterData requests, proven here by direct enumeration/trace but not yet by an actual live triage-model round trip with all 4 orbits concurrently ticking"
DECISIONS:
  - "5-tool set (not the design doc's implied 6): list_cluster_role_bindings deliberately dropped from orphaned-powerful-serviceaccount's own tool sequence, both as a documented coverage-scope limitation and because it restores eval-stub disambiguability"
  - "ZERO new Helm RBAC rules needed -- verified by direct cross-reference against role.yaml's 7 rules and clusterrole.yaml's 2 rules, not assumed"
  - "local-triage-stub.ts's KeyRule.present widens to string | string[] so excessive-permission-binding's rule can require both roles AND clusterRoleBindings present, restoring uniqueness now that orphaned-powerful-serviceaccount also produces a top-level roles key"
  - "New EmptyResultRule ({emptyOf: string, ownerPreambleSubstring: string}) + a new zero-candidate fallback tier in selectIncidentId(), needed because missing-default-deny-networkpolicy has no K8s object to attach a correlation label to at all -- the first investigation in this project with this shape"
  - "ownerPreambleSubstring (fresh-review pass 1 fix): emptyOf alone cannot tell apart two different orbits' own investigations that independently produce byte-identical empty clusterData (missing-default-deny-networkpolicy vs unrestricted-egress-networkpolicy, both {networkPolicies: []}) once all 4 orbits run concurrently in one process against one shared stub endpoint -- resolved by requiring the request's own fixed, cluster-data-independent system-message preamble (buildTriagePrompt()'s own per-orbit 'You are the {orbit}-orbit triage model...' constant) to also match before the fallback fires"
  - "Posture's own exit-gate script deliberately excludes unrestricted-egress-networkpolicy.yaml and defensively deletes any leftover NetworkPolicy, since that fixture's own planted object is fixture-incompatible with missing-default-deny-networkpolicy's own zero-NetworkPolicy trigger condition in the same shared, single watched namespace"
  - "Both of Identity's own deferred stale orbit-count comments in main.ts (cost-cap explanation, sweepState JSDoc) are fixed in this build's Phase 3, per the task's own recommendation not to compound the drift a third time"
OPEN_DECISIONS: []
DIFFERENCES_FROM_AGREEMENT:
  - "Design doc's Architecture section implied a 6-tool set (orbit-identity's 5 plus list_network_policies) for orbit-posture -- this plan narrows to 5 tools, dropping list_cluster_role_bindings from orphaned-powerful-serviceaccount's own scope, resolved directly from a genuine eval-stub-disambiguation constraint plus an independently-justifiable heuristic-limitation framing, not left implicit."
  - "Design doc's own Success Criteria said Helm RBAC extension 'may' need zero new rules and asked this plan to verify concretely -- this plan confirms definitively (not merely 'may') that zero new rules are needed, via direct cross-reference."
  - "Design doc did not anticipate that missing-default-deny-networkpolicy's own absence-of-object trigger condition has no natural label carrier at all -- this plan specifies a full, novel extension to evals/src/stub-servers/local-triage-stub.ts's existing disambiguation mechanism to solve this, rather than leaving it as an implementation-time surprise."
  - "Fresh review pass 1 found the original EmptyResultRule design (emptyOf alone) could cross-route Network orbit's own live request to Posture's canned response during Phase 5's own exit gate -- this revision adds ownerPreambleSubstring as a required second disambiguator, proven correct in both directions, rather than leaving the mechanism as originally (insufficiently) specified."
RECOMMENDED_DEFAULTS: []
PLANNING_REVIEW_STATUS: revised_after_review
PLANNING_REVIEW_RUNS: 1
ALTERNATIVES: []
DRAWBACKS: []
PROVABLE_PROPERTIES:
  - "P1: orphaned-powerful-serviceaccount's fixed tool-call sequence depends only on ctx.namespace, never on any previously-fetched tool output"
  - "P2: missing-default-deny-networkpolicy's fixed tool-call sequence likewise depends only on ctx.namespace"
  - "P3: Neither investigation's instruction preamble interpolates any cluster-derived value"
  - "P4: orphaned-powerful-serviceaccount's evidence never includes the full pods/roleBindings/roles/clusterRoles lists -- only the one resolved matched Role/ClusterRole and a computed referencingPodCount"
  - "P5: missing-default-deny-networkpolicy's evidence's networkPolicies field is always [] by construction"
  - "P6: A ServiceAccount referenced by at least one live pod is never a subject of a reported orphaned-powerful-serviceaccount finding, regardless of how permissive its bound Role is"
  - "P7: local-triage-stub.ts's 3 key-based rules (cluster-admin-sa/excessive-permission-binding/orphaned-powerful-serviceaccount) are pairwise mutually exclusive across all 3 of their own real key-sets, proven by direct enumeration"
  - "P8: local-triage-stub.ts's EmptyResultRule fallback tier never resolves a zero-candidate request to an incident id owned by a different orbit than the one that actually issued the request -- ownerPreambleSubstring makes missing-default-deny-networkpolicy and unrestricted-egress-networkpolicy mutually exclusive even though both can produce byte-identical empty clusterData, proven by direct trace in both directions"
BLOCKING: false
NEXT_ACTION: "build"
REMEDIATION_NEEDED: false
REQUIRES_REMEDIATION: false
REMEDIATION_REASON: null
GATE_PASSED: true
USER_INPUT_NEEDED: []
MEMORY_NOTES:
  learnings:
    - text: "When two investigations across different orbits end up fetching the exact same tool set, their clusterData top-level KEY sets become byte-identical, making local-triage-stub.ts's key-based disambiguation mathematically impossible (not just harder) -- resolve by narrowing one investigation's own scope to drop a tool it can independently justify not needing (a documented heuristic limitation), restoring a genuine subset/superset key relationship."
      confidence: 0.9
    - text: "An investigation whose trigger condition is the ABSENCE of any K8s object of a given kind has no natural object to attach an orbital.dev/incident-id correlation label to -- local-triage-stub.ts's selectIncidentId() needed a new EmptyResultRule + zero-candidate fallback tier (checking the real, parsed clusterData for a genuinely empty array at a known key) to route its canned response at all. This is the first investigation in the project with this shape; keep this pattern for any future absence-based investigation."
      confidence: 0.9
    - text: "A planted-incident fixture that requires 'zero objects of kind X in ctx.namespace' is fixture-incompatible with any OTHER already-existing fixture that plants an object of kind X in the SAME shared, single watched namespace -- ctx.namespace is global (ORBITAL_WATCH_NAMESPACE), not per-fixture-scopable. Resolve by having that one investigation's own exit-gate script deliberately exclude the conflicting fixture (documented inline) plus a defensive delete, accepting that the conflicting fixture's own verdict is not re-proven in THIS exit gate (its own dedicated exit-gate script still proves it independently)."
      confidence: 0.9
    - text: "Before assuming a new orbit's tool set must mirror a design doc's Architecture section literally, cross-reference each investigation's OWN real data needs plus any eval-stub-disambiguation constraint the tool-set choice would create -- the design doc's own Architecture section is a starting point, not a frozen contract, per the same precedent already established by the Identity orbit plan's own tool-set correction."
      confidence: 0.85
    - text: "When multiple orbits share ONE eval-stub endpoint (OPEN-1 Option C), an absence-of-object EmptyResultRule keyed only on 'is this clusterData key present-and-empty' is NOT sufficient once two different orbits' own investigations can produce byte-identical empty clusterData (e.g. two investigations that both call list_network_policies) -- a second, independent, cluster-data-INDEPENDENT signal is required to identify which orbit actually issued the request. buildTriagePrompt()'s own fixed, per-orbit system-message preamble ('You are the {orbit}-orbit triage model...', confirmed identical convention across all orbits) is already present in the same request and safe to read for ROUTING purposes only, since it never varies with cluster/incident data -- this does not compromise the stub's own 'never inspects the system message for content/instruction-following' honesty property, since no instruction-following occurs, only a fixed-constant identity check."
      confidence: 0.9
  patterns:
    - text: "charts/orbital's Role/ClusterRole RBAC coverage should be cross-referenced directly against a new orbit's FINAL tool list (after any scope narrowing) before assuming new rules are needed -- by the 4th orbit, most common K8s read-only resource types (pods, rolebindings, clusterrolebindings, roles, clusterroles, networkpolicies, services, deployments) are already covered by prior orbits' own extensions, making a zero-RBAC-diff orbit a realistic, not just theoretical, outcome."
      confidence: 0.85
    - text: "When a silent-failure-hunter defers a stale-comment finding as 'non-blocking documentation debt' during one orbit's build, the NEXT orbit's own generalization phase (which touches the same functions again) is the natural, low-cost point to finally fix it -- don't let it compound to a 3rd stale generation."
      confidence: 0.85
  verification: []
```
