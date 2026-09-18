# Network Orbit Design

> **Amendment (2026-09-10):** During planning, `charts/orbital` was found to have exactly ONE
> Deployment/pod/ServiceAccount/evidence-log today (built when only one orbit existed), not
> one-per-orbit as this doc and `plan_v1.md` assumed as a principle. The user resolved this
> (`OPEN-1` in `docs/plans/2026-09-10-network-orbit-plan.md`) as **Option C: orbit-network runs
> in-process inside the existing orchestrator container, sharing its ServiceAccount/evidence log
> with an extended Role** — no new Deployment/ServiceAccount/PVC. Every "second Deployment" /
> "own ServiceAccount" reference below is superseded by this — the plan file is the authoritative
> source for what actually gets built; this doc's narrative is left otherwise unchanged as the
> historical record of the brainstorm.

## Purpose

Ship Orbital's second orbit — the first piece of v1.1 scope, per `plan_v1.md` line 68 ("Network, identity and posture orbits (v1.1, one at a time, same accept template as Phase 2)"). Closes a real, product-visible gap: the shipped verdict-detail UI already renders a timeline entry for `orbit:'Network'` reading "Egress destination for this process is not observed in v1 ... confirm at the CNI or firewall by hand" — today nothing backs that orbit at all.

## Users

Same as the rest of Orbital: the security/SRE team consuming verdicts in the control-room UI. No new user type.

## Success Criteria

- [ ] A new `packages/orbit-network` package exists, following `packages/orbit-workloads`'s established shape (read-only tools via `TrustedToolRegistry`, fixed-tool-sequence investigations, `appendVerdict` into the shared evidence log).
- [ ] Two real investigations run against a live cluster: (1) a workload with no `NetworkPolicy` restricting egress, or one with an overly broad allow (e.g. `0.0.0.0/0`), and (2) a `Service` of type `LoadBalancer`/`NodePort` newly exposing a workload externally.
- [ ] `charts/orbital` gains a second orbit Deployment + its own ServiceAccount/Role (`get/list/watch` only), matching the "one ServiceAccount + Role per orbit" model already documented in `plan_v1.md`.
- [ ] `packages/orchestrator`'s orbit-registry fans out to both orbits; verdicts from either land in the same evidence log and render correctly in the already-shipped UI (the Network orbit-node flips from "not built · after v1" to live).
- [ ] Real, live-cluster proof: `evals/src/incidents/` gains planted fixtures for both investigations, proven against a `kind` cluster via the same exit-gate pattern Phase 2 used (`scripts/demo.sh` or an equivalent integration spec) — not unit specs alone.

## Constraints

- TypeScript, Node 22, pnpm workspaces, vitest, no Nx.
- No new runtime dependency — both investigations read standard K8s API objects (`networking.k8s.io/v1 NetworkPolicy`, core `v1 Service`) already reachable via the existing `@kubernetes/client-node` dependency pattern `orbit-workloads` uses. No ADR needed.
- Tools are in-process, not MCP; every tool call goes through `TrustedToolRegistry`, RBAC `get/list/watch` only, enumerated against the write-verb denylist test (mirrors `orbit-workloads`'s own test).
- Never modify `../ai-craft`, `../shield`, `../pulse`.
- Every verdict appended to the hash-chained evidence log before delivery.
- Correlate planted-incident fixtures via a stable label (`orbital.dev/incident-id`), not pod name — the same fragility Phase 2 hit and fixed 3 times before landing on this pattern.

## Out of Scope

- Real flow/traffic visibility (Cilium/Hubble or any CNI-specific data source) — explicitly deferred; this orbit is K8s-native-only for v1.1.
- DNS query-level detection ("egress to a never-seen domain") — vanilla K8s Events carry no DNS query content, so this needs real flow visibility anyway; deferred alongside it, not attempted with a weaker proxy.
- Ingress resource analysis — assumes an ingress controller is installed, which isn't guaranteed on every cluster including the project's own demo `kind` cluster today.
- Modifying `orbit-workloads`'s existing `unusual-egress-from-events` investigation — it stays exactly as-is. It's a structurally different signal (a crude keyword heuristic over pod logs, explicitly documented in its own source comment as a stand-in "since no network orbit exists yet"), not something this orbit replaces or extends.
- Identity and Posture orbits — separate future work, one at a time per `plan_v1.md`'s own phrasing.
- A generic multi-orbit framework/base-class extraction — YAGNI for a second orbit; revisit if/when a third orbit makes the duplication actually costly.

## Approach Chosen

**New standalone package (`packages/orbit-network`), mirroring `packages/orbit-workloads` exactly** — its own `TrustedToolRegistry` instance, its own investigations, its own `schedule.ts`, wired into `packages/orchestrator`'s orbit-registry as a second fan-out target.

Rejected: folding Network investigations into `orbit-workloads` as additional files sharing one package/registry. This would blur the per-orbit RBAC boundary that's core to Orbital's security story (`charts/orbital` gives each orbit its own ServiceAccount + Role, least-privilege per orbit) — a shared package undermines the very thing the product claims. The one-package-per-orbit convention is already established by `orbit-workloads`'s own name and by `plan_v1.md`'s explicit "one ServiceAccount + Role per orbit" line.

## Architecture

- `packages/orbit-network/src/`: two new read-only tools (`list_network_policies`, `list_services`) registered through the same `TrustedToolRegistry` pattern as `orbit-workloads`'s 6 tools; two investigations (`unrestricted-egress-networkpolicy.ts`, `externally-exposed-service.ts`) each running a fixed tool-call sequence, dispatching a triage prompt, and calling `assembleAndAppendVerdict` (the exact shared verdict-construction helper `orbit-workloads` already has — reuse it, don't duplicate it; check whether it should move to `packages/core` or stay duplicated per-orbit, planner's call).
- `charts/orbital`: a second orbit Deployment (`orbit-network`), its own ServiceAccount + Role scoped to `get/list/watch` on `networkpolicies` and `services` only.
- `packages/orchestrator`: orbit-registry gains a second entry; existing fan-out/correlation/delivery logic is unchanged (it's already designed for N orbits, per Phase 3's own architecture).
- `packages/ui`: no code change expected — `OrbitalView.tsx`'s Network node already renders live/dim based on real orbit-status data; it flips automatically once the server starts reporting a live Network orbit. Confirm this during planning rather than assuming.

## Data Flow

Orchestrator's scheduler ticks → fans out to both orbit-workloads and orbit-network investigations → each dispatches its fixed tool sequence against the live cluster (read-only) → triage model flags a finding → verdict assembled and appended to the shared hash-chained evidence log → server serves it over REST/SSE → UI renders it, now with two real orbit nodes instead of one.

## Error Handling

Mirrors `orbit-workloads`'s existing pattern exactly: `dispatchAndParse()` throws a clear, attributable error on any failed tool call rather than letting a `{error: 'k8s-api-error', ...}` shape flow through as real data.

## Testing Strategy

- Unit specs per tool and per investigation, mirroring `orbit-workloads`'s existing spec structure.
- Real planted-incident fixtures in `evals/src/incidents/`: one workload deployed with no `NetworkPolicy` (or an overly-broad one), one `Service` of type `NodePort`/`LoadBalancer` newly created — both labeled with a stable `orbital.dev/incident-id` for correlation.
- Live-cluster exit gate against a real `kind` cluster (same pattern as Phase 2/3's own exit gates and `scripts/demo.sh`), proving both investigations produce real verdicts — not unit specs alone.

## Questions Resolved

- Q: How should the Network orbit get egress/flow visibility, given no CNI with flow data is installed anywhere in this project's tooling today?
  A: K8s-native only (`NetworkPolicy`, `Service`/`Endpoint` topology) — no new cluster prerequisite, no new dependency.
- Q: What should the orbit's first investigation(s) check, given that constraint?
  A: Two investigations — unrestricted/overly-broad egress `NetworkPolicy` posture, and newly-externally-exposed `Service`.
- Q: What's explicitly out of scope?
  A: Real flow/traffic visibility (and, as a direct consequence, DNS-query-level detection which needs it), Ingress analysis (unguaranteed ingress controller), and any change to the existing `unusual-egress-from-events` investigation.
