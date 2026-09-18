# Identity Orbit Design

## Purpose

Ship Orbital's third orbit — the second piece of v1.1 scope, per `plan_v1.md` line 68 ("Network, identity and posture orbits (v1.1, one at a time, same accept template as Phase 2)"), following the Network orbit (2nd orbit, complete). Adds real, K8s-native RBAC-misconfiguration coverage distinct from what already exists: `packages/orbit-workloads`'s `service-account-cluster-admin` investigation only catches the literal `roleRef.name === 'cluster-admin'` case bound to a used ServiceAccount. `docs/foundation-v0.1.md`'s own Identity row ("Kubernetes audit log, RBAC, service accounts" — example incidents: exec by a user who never execs in prod, new ClusterRoleBinding with cluster-admin, secret access outside baseline) shows most of its aspirational examples need a K8s audit-log ingestion pipeline this project doesn't have (same constraint class as the Network orbit's "no CNI/Hubble" gap) — the one RBAC-object-only example is already built. This orbit's job is to add the next layer of RBAC-object-only signal that isn't a duplicate.

## Users

Same as the rest of Orbital: the security/SRE team consuming verdicts in the control-room UI. No new user type.

## Success Criteria

- [ ] A new `packages/orbit-identity` package exists, mirroring `packages/orbit-workloads`/`packages/orbit-network`'s established shape exactly (own `TrustedToolRegistry` instance via `createIdentityTrustedRegistry`, own `tools/`, `model-tier/`, `prompt/`, `investigations/`, `schedule.ts`, `run-investigation.ts`, `index.ts` barrel).
- [ ] Two real investigations run against a live cluster: (1) **excessive-permission binding** — a Role/ClusterRole with wildcard (`"*"`) verbs/resources bound to a ServiceAccount actually used by a live pod, generalizing beyond the existing narrow cluster-admin-name-match; (2) **cross-namespace RoleBinding** — a namespaced RoleBinding whose subject ServiceAccount lives in a different namespace than the RoleBinding itself, a real RBAC boundary-violation pattern.
- [ ] `charts/orbital`'s existing single Role (orchestrator's ServiceAccount, per the Network orbit's binding `OPEN-1`→Option C precedent) gains new read-only rules for whatever new K8s objects these investigations need (likely `rbac.authorization.k8s.io/v1` `roles`/`clusterroles`, in addition to the already-granted `rolebindings`/`clusterrolebindings`) — no new Deployment/ServiceAccount/PVC.
- [ ] `packages/orchestrator`'s orbit-registry fans out to a third orbit; verdicts land in the same shared evidence log and render in the already-shipped UI (Identity orbit-node flips from "not built" to live).
- [ ] `FLOW_TARGETS` in `packages/ui/src/screens/OrbitalView.tsx` is refactored from a loose `Record<string, {...}>` to `Record<(typeof LIVE_ORBIT_NAMES)[number], {...}>`, closing the silent-render-failure risk the Network orbit's Phase 6 hunter flagged — this is that 3rd-orbit moment.
- [ ] Real, live-cluster proof: `evals/src/incidents/` gains planted fixtures for both investigations, proven against a `kind` cluster via the same exit-gate pattern the Network orbit used — not unit specs alone.

## Constraints

- TypeScript, Node 22, pnpm workspaces, vitest, no Nx.
- No new runtime dependency — both investigations read standard K8s RBAC API objects (`rbac.authorization.k8s.io/v1` `Role`/`ClusterRole`/`RoleBinding`/`ClusterRoleBinding`) already reachable via the existing `@kubernetes/client-node` pattern. No ADR needed.
- Tools in-process, not MCP; every tool call through `TrustedToolRegistry`, RBAC `get/list/watch` only, enumerated against the write-verb denylist test.
- `orbit-identity` cannot import `orbit-workloads`'s registry or tool instances — own `TrustedToolRegistry` instance, per the per-orbit RBAC isolation Durable Decision established during the Network orbit build.
- **OPEN-1 precedent is binding, not re-litigated**: `orbit-identity` runs in-process inside the existing `orchestrator` container, sharing its ServiceAccount/evidence log, with the Role extended by new rules — no new Deployment/ServiceAccount/PVC.
- Never modify `../ai-craft`, `../shield`, `../pulse`.
- Every verdict appended to the hash-chained evidence log before delivery.
- Planted-incident eval fixtures correlate via the stable `orbital.dev/incident-id` label, not pod name.
- Any new workspace-package dependency needs matching `COPY packages/orbit-identity/package.json packages/orbit-identity/package.json` lines added to **both** the root `Dockerfile` and `evals/Dockerfile`'s `deps` stage proactively (missed once per Dockerfile during the Network orbit build).

## Out of Scope

- Anything requiring real K8s audit-log ingestion ("exec by a user who never execs in prod", "secret access outside baseline") — no audit-log pipeline exists in this project; explicitly deferred, not attempted with a weaker proxy.
- **Orphaned-but-powerful ServiceAccount** detection (a ServiceAccount with a dangerous binding but not referenced by any live pod) — considered and explicitly deferred: this is more a hygiene/drift signal that likely belongs to the future Posture orbit's scope, not Identity's "who has excessive/misplaced active access" framing.
- **Automount-token exposure** detection (pods whose ServiceAccount has a non-trivial binding and `automountServiceAccountToken` not disabled) — considered and explicitly deferred in favor of the cross-namespace-binding signal; may be revisited as a future Identity investigation.
- Modifying `orbit-workloads`'s existing `service-account-cluster-admin` investigation — stays exactly as-is; it's a narrower, already-shipped signal this orbit does not replace or subsume.
- Posture orbit — separate future work, one at a time per `plan_v1.md`'s own phrasing.
- A generic multi-orbit framework/base-class extraction — still YAGNI at three orbits; each remains a standalone package.

## Approach Chosen

**New standalone package (`packages/orbit-identity`), mirroring `packages/orbit-workloads`/`packages/orbit-network` exactly** — its own `TrustedToolRegistry` instance, its own investigations, its own `schedule.ts`, wired into `packages/orchestrator`'s orbit-registry as a third fan-out target, running in-process in the same orchestrator container per the binding `OPEN-1` Option C precedent.

Rejected: folding into `orbit-workloads` (blurs per-orbit RBAC isolation, same reasoning as the Network orbit's rejection of this option). Rejected: a shared multi-orbit "RBAC-object" base package — YAGNI at three orbits, each orbit's investigations remain small and independently reviewable; revisit only if a fourth orbit makes the now-3x-duplicated `dispatch-and-parse.ts`/`assemble-verdict.ts` pattern demonstrably costly (not yet the case, per the Network orbit's own explicit YAGNI decision).

## Architecture

- `packages/orbit-identity/src/`: two new read-only tools (`list_roles`, `list_cluster_roles` — the rule-set-bearing objects; `list_role_bindings`/`list_cluster_role_bindings` are re-implemented as this orbit's own tool instances, not imported from `orbit-workloads`, per the RBAC-isolation constraint) registered through the same `TrustedToolRegistry` pattern; two investigations (`excessive-permission-binding.ts`, `cross-namespace-role-binding.ts`) each running a fixed tool-call sequence, dispatching a triage prompt, and calling an own-package `assembleAndAppendVerdict` (duplicated per-orbit, matching the Network orbit's explicit Durable Decision not to share this helper via `packages/core`).
- `charts/orbital/templates/role.yaml`: existing single Role gains new rule blocks for `rbac.authorization.k8s.io/v1` `roles`/`clusterroles` (`get`/`list`/`watch` only) — `rolebindings`/`clusterrolebindings` are already granted from the Workloads orbit's rules and are reused, not re-granted.
- `packages/orchestrator`: orbit-registry gains a third entry (`IDENTITY_ORBIT`); fan-out/correlation/delivery logic unchanged (already N-orbit-shaped since the Network orbit build); the existing `sharedSweepState`/`startOrbits()`/`exitIfBothOrbitsFailed()`-style helpers need review for a 3-orbit shape (planner's call — e.g. `exitIfBothOrbitsFailed` naming/logic may need to become `exitIfAllOrbitsFailed`).
- `packages/ui`: `OrbitalView.tsx`'s `LIVE_ORBIT_NAMES` gains `'Identity'`; `UNBUILT_ORBITS` shrinks to `['Posture']`; `FLOW_TARGETS` is refactored to `Record<(typeof LIVE_ORBIT_NAMES)[number], {...}>` (closing the typing debt) as part of adding Identity's real coordinates; a third `renderLiveOrbitNode()` call is added.

## Data Flow

Orchestrator's scheduler ticks → fans out to orbit-workloads, orbit-network, and orbit-identity investigations → each dispatches its fixed tool sequence against the live cluster (read-only) → triage model flags a finding → verdict assembled and appended to the shared hash-chained evidence log → server serves it over REST/SSE → UI renders it, now with three real orbit nodes.

## Error Handling

Mirrors the existing pattern exactly: `dispatchAndParse()` throws a clear, attributable error on any failed tool call rather than letting a `{error: 'k8s-api-error', ...}` shape flow through as real data.

## Testing Strategy

- Unit specs per tool and per investigation, mirroring the existing spec structure (including a registry-denylist spec for the two new tools).
- Real planted-incident fixtures in `evals/src/incidents/`: one workload whose ServiceAccount is bound to a wildcard-permission Role/ClusterRole, one namespaced RoleBinding whose subject ServiceAccount lives in a different namespace — both labeled with `orbital.dev/incident-id`.
- Live-cluster exit gate against a real `kind` cluster (same pattern as the Network orbit's own exit gate and `scripts/demo.sh`), proving both investigations produce real verdicts.
- A UI check (visual, via `scripts/demo.sh` + chrome-devtools MCP, matching the Network orbit's Phase 6 human-verify) confirming three live orbit nodes render correctly and the `FLOW_TARGETS` refactor didn't regress Workloads'/Network's existing coordinates.

## Questions Resolved

- Q: Given `service-account-cluster-admin` already exists, what distinct K8s-native signal should a dedicated Identity orbit add?
  A: Two investigations — excessive-permission (wildcard) Role/ClusterRole bindings, generalizing beyond the hardcoded cluster-admin-name check; and cross-namespace RoleBinding, a real boundary-violation pattern neither existing investigation covers.
  (Orphaned-but-powerful ServiceAccount and automount-token-exposure were considered and explicitly deferred — see Out of Scope.)
- Q: Should the `FLOW_TARGETS` typing debt be fixed now or deferred again?
  A: Fixed now, as part of this orbit's UI phase — this is the exact 3rd-orbit moment the risk was flagged against.
