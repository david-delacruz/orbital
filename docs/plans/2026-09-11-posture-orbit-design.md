# Posture Orbit Design

## Purpose

Ship Orbital's fourth orbit — the third and final piece of v1.1 scope per `plan_v1.md` line 68 ("Network, identity and posture orbits (v1.1, one at a time, same accept template as Phase 2)"). Once this ships, v1.1 is fully complete: Network, Identity, and Posture will all be live alongside the original Workloads orbit.

`docs/foundation-v0.1.md`'s Posture row ("CIS benchmarks, Git vs live, policy" / example incidents: "drift from Git, benchmark regression, policy exceptions accumulating") describes signals this project cannot build today without a new dependency: no CIS-benchmark scanner is integrated, no GitOps/Git-diff data source exists anywhere in this project's tooling, and the project's own `PolicyArtifact`/`packages/core/src/policy` system evaluates a structurally different kind of "policy" (Orbital's own agents' tool-call permissions, not the monitored cluster's admission/PodSecurity exceptions). This orbit instead ships the two K8s-native configuration-drift signals that fit the Posture framing (latent risk from configuration, not active misuse) and were explicitly deferred from the Identity orbit's own scope during its brainstorming.

## Users

Same as the rest of Orbital: the security/SRE team consuming verdicts in the control-room UI. No new user type.

## Success Criteria

- [ ] A new `packages/orbit-posture` package exists, mirroring `packages/orbit-workloads`/`packages/orbit-network`/`packages/orbit-identity`'s established shape (own `TrustedToolRegistry` instance via `createPostureTrustedRegistry`, own tools/model-tier/prompt/investigations/schedule.ts/run-investigation.ts/index.ts barrel).
- [ ] Two real investigations run against a live cluster: (1) **orphaned-powerful-serviceaccount** — a ServiceAccount bound to a Role/ClusterRole with a wildcard-granting rule but NOT referenced by any live pod in `ctx.namespace`; (2) **missing-default-deny-networkpolicy** — `ctx.namespace` has zero `NetworkPolicy` objects at all.
- [ ] `charts/orbital`'s existing single Role/ClusterRole (per `OPEN-1` Option C, unchanged across all 4 orbits) is extended by only the new read-only rules this orbit's tools need (reusing already-granted resources — `roles`, `clusterroles`, `rolebindings`, `clusterrolebindings`, `pods`, `networkpolicies` — where possible; verify what's genuinely new during planning, not assumed here).
- [ ] `packages/orchestrator`'s orbit-registry fans out to a 4th orbit; verdicts land in the same shared evidence log and render in the already-shipped UI (Posture orbit-node flips from "not built" to live — the last dim node).
- [ ] Real, live-cluster proof: `evals/src/incidents/` gains planted fixtures for both investigations, proven against a `kind` cluster via the same exit-gate pattern the Network and Identity orbits used.

## Constraints

- TypeScript, Node 22, pnpm workspaces, vitest, no Nx.
- No new runtime dependency — both investigations read standard K8s objects (`v1 Pod`, `rbac.authorization.k8s.io/v1 Role/ClusterRole/RoleBinding/ClusterRoleBinding`, `networking.k8s.io/v1 NetworkPolicy`) already reachable via the existing `@kubernetes/client-node` pattern. No ADR needed.
- Tools in-process, not MCP; every tool call through `TrustedToolRegistry`, RBAC `get/list/watch` only, per-orbit isolated registry — `orbit-posture` cannot import `orbit-identity`'s or `orbit-network`'s tool instances, even though the underlying K8s object types overlap (per-orbit RBAC isolation Durable Decision, established across all 3 prior orbits).
- **OPEN-1 Option C precedent is binding, not re-litigated**: `orbit-posture` runs in-process inside the existing orchestrator container, sharing its ServiceAccount/evidence log, with the Role/ClusterRole extended by new rules — no new Deployment/ServiceAccount/PVC.
- `evals/src/stub-servers/local-triage-stub.ts`'s `DISAMBIGUATING_KEY` map must get correct, top-level-key-based entries for both new incidents, cross-checked against every existing incident across all 4 orbits for collisions (this exact bug class caused 2 REM-FIX cycles during the Identity orbit build — get it right the first time).
- Both Dockerfiles need matching `COPY packages/orbit-posture/package.json` lines from the start.
- Planted-incident eval fixtures correlate via the stable `orbital.dev/incident-id` label, not pod name.

## Out of Scope

- CIS-benchmark scanning, Git-vs-live drift detection, and admission/PodSecurity policy-exception tracking — all three of foundation-v0.1.md's literal Posture signals require a new dependency or data source this project does not have; explicitly deferred, not attempted with a weaker proxy.
- Resource-limit/request posture (pods without CPU/memory limits set) and automount-service-account-token exposure — both considered during brainstorming and explicitly deferred in favor of the two chosen signals (resource limits is more an operational/reliability signal than a security-posture one; automount-token exposure may be revisited as a future Posture investigation).
- Modifying any existing investigation in `orbit-workloads`, `orbit-network`, or `orbit-identity` — all three stay exactly as-is.
- A generic multi-orbit framework/base-class extraction — still YAGNI at four orbits, per the explicit Durable Decision already made twice (Network orbit, reaffirmed Identity orbit).
- The `## Later` weekly-posture-report UI concept from `docs/foundation-v0.1.md` line 46 — a v2+ concept, not part of this orbit's UI scope (Posture's UI work here is only the same "flip from dim to live" pattern the other 2 orbits used).

## Approach Chosen

**New standalone package (`packages/orbit-posture`), mirroring the 3 existing orbit packages exactly** — its own `TrustedToolRegistry` instance, its own investigations, its own `schedule.ts`, wired into `packages/orchestrator`'s orbit-registry as a fourth fan-out target, running in-process in the same orchestrator container per the binding `OPEN-1` Option C precedent.

Rejected: folding into `orbit-identity` (both investigations touch RBAC-adjacent or namespace-adjacent objects `orbit-identity`/`orbit-network` already have tools for) — rejected for the same reason this was rejected twice before: it would blur the per-orbit RBAC isolation that's core to the product's security story. Rejected: a shared multi-orbit "K8s object lister" base package — still YAGNI at 4 orbits; the per-orbit tool duplication has not yet become demonstrably costly enough to justify the abstraction, per the same Durable Decision reaffirmed in the Network and Identity designs.

## Architecture

- `packages/orbit-posture/src/`: tools needed — `list_pods`, `list_role_bindings`, `list_cluster_role_bindings`, `list_roles`, `list_cluster_roles` (own instances, mirroring `orbit-identity`'s exact shape, for `orphaned-powerful-serviceaccount`), `list_network_policies` (own instance, mirroring `orbit-network`'s shape, for `missing-default-deny-networkpolicy`) — registered through the same `TrustedToolRegistry` pattern; two investigations each running a fixed tool-call sequence, dispatching a triage prompt, and calling an own-package `assembleAndAppendVerdict` (duplicated per-orbit, matching the established Durable Decision).
- `charts/orbital/templates/role.yaml`/`clusterrole.yaml`: extended only for genuinely new resource grants this orbit's tools need beyond what's already granted (planner to verify exact current rule counts fresh, per the established discipline of never trusting a stale count).
- `packages/orchestrator`: orbit-registry gains a fourth entry (`POSTURE_ORBIT`); the 2-orbit-then-3-orbit generalization pattern (`startOrbits()`/`stopSchedulers()`/`exitIfAllOrbitsFailed()`) needs a further named-field extension to 4 handles, following the exact same style used for the 2→3 transition.
- `packages/ui`: `OrbitalView.tsx`'s `LIVE_ORBIT_NAMES` gains `'Posture'`; `UNBUILT_ORBITS` becomes empty (`[]` — this is the last orbit); `FLOW_TARGETS` gains a `Posture` entry at the position the sole remaining dim node currently occupies.

## Data Flow

Orchestrator's scheduler ticks → fans out to all 4 orbits' investigations → each dispatches its fixed tool sequence against the live cluster (read-only) → triage model flags a finding → verdict assembled and appended to the shared hash-chained evidence log → server serves it over REST/SSE → UI renders it, now with all 4 orbits live and zero dim "not built" nodes remaining.

## Error Handling

Mirrors the existing pattern exactly: `dispatchAndParse()` throws a clear, attributable error on any failed tool call rather than letting a `{error: 'k8s-api-error', ...}` shape flow through as real data.

## Testing Strategy

- Unit specs per tool and per investigation, mirroring the existing spec structure (including a registry-denylist spec for the new tools).
- Real planted-incident fixtures in `evals/src/incidents/`: one ServiceAccount with a wildcard-granting binding and zero referencing pods, one namespace with zero NetworkPolicy objects — both labeled with `orbital.dev/incident-id` where the investigation's own correlation strategy needs it (planner to specify exact label placement per each investigation's real tool-call/evidence shape, mirroring the established per-investigation precedent).
- Live-cluster exit gate against a real `kind` cluster (same pattern as the Network and Identity orbits' own exit gates), proving both investigations produce real verdicts.
- A UI check (visual, via `scripts/demo.sh` + chrome-devtools MCP, matching prior orbits' human-verify checkpoint) confirming all 4 orbit nodes render correctly with zero remaining dim nodes.

## Questions Resolved

- Q: Given none of foundation-v0.1.md's literal Posture signals (CIS benchmarks, Git-vs-live drift, policy exceptions) are achievable without a new dependency, what K8s-native signal should the Posture orbit actually use?
  A: Two investigations — orphaned-but-powerful ServiceAccount (a dangerous RBAC binding with zero referencing live pods, explicitly deferred from Identity's own scope for exactly this orbit) and missing-default-deny NetworkPolicy (a namespace with zero NetworkPolicy objects at all, structurally distinct from Network orbit's own checks of existing policies).
  (Resource-limit/request posture and automount-token exposure were considered and explicitly deferred — see Out of Scope.)
