# 0012 — API-server egress detection

Status: accepted, 2026-10-08. (The watch-scope plan calls this ADR 0011; that number was free when the
plan was written and is now taken by `0011-watch-scope-and-namespace-rbac.md`. Every "ADR 0011"
reference to API-server egress in that plan means this file.)

## Context

The chart's NetworkPolicy allows egress to the API server through `network.kubernetesServiceCIDR`,
which defaulted to kind's `10.96.0.1/32`. That is wrong almost everywhere else, and wrong on CNIs that
evaluate policy after kube-proxy DNAT (Calico, k3s kube-router), where the destination is the endpoint
IP on 6443 and a ClusterIP-only rule is blocked (OVH finding CP-NODEIP). The only signal was a NOTES
warning. A wrong value shows up as an orbit that silently cannot read the cluster.

## Decision

**D1 `network.apiServer.cidrs` (default `[]`), with this precedence:**
1. `network.kubernetesServiceCIDR`: the legacy single value, now defaulting to `""`. When set it is
   rendered verbatim and alone, exactly as before (OVH).
2. `network.apiServer.cidrs`: explicit list, rendered verbatim.
3. Auto: `lookup` of Service `default/kubernetes` (`spec.clusterIPs`, falling back to `spec.clusterIP`)
   plus EndpointSlice `default/kubernetes` (`endpoints[].addresses[]`, `ports[].port`), falling back to
   Endpoints `default/kubernetes`. Every IP is rendered `/32` (IPv4) or `/128` (IPv6), deduplicated and
   sorted. Ports are `443` and `6443` plus any extra endpoint port.
4. If the lookup returns nothing (`helm template`, `--dry-run=client`, Argo CD, or the object does not
   exist), `helm template`, `install` and `upgrade` fail with an actionable message naming the
   `kubectl` commands. `helm lint` does not fail: it prints the message as `[INFO] Fail:` and exits 0.
   Helm 3.16 `lookup` returns empty only for NotFound; a forbidden read is propagated as a raw
   `error calling lookup: ... forbidden` from install and upgrade.
Setting both 1 and 2 fails the render.

**D2 No pre-install hook Job.** It would run before the chart's NetworkPolicy exists, so it would not
test the rule that matters; it would also need its own ServiceAccount, image and policy, and maps poorly
onto GitOps hooks.

**D3 In-pod self-check.** The server checks `GET /version` (allowed to every authenticated identity by the
default `system:public-info-viewer` binding, so no RBAC change) at startup and every 5 minutes with a 5 s
timeout, classifying the result with a pure core function. `GET /health` gains an `apiServer` field and
stays HTTP 200, because it is the readiness target and a failing readiness probe would hide the UI that
must show the problem. The orchestrator runs the same check once at startup and logs one actionable
`ERROR` line. Raw error messages are never surfaced. The orchestrator and server build on the existing
Kubernetes reachability probe (`packages/orchestrator/src/kube-probe.ts`, ADR 0010 D8) rather than adding a
second one.

**D5 Explicit CIDRs are validated, not rendered blindly.** `network.apiServer.cidrs` and the deprecated
`network.kubernetesServiceCIDR` must be control-plane addresses. `values.schema.json` accepts only a
well-formed CIDR with a prefix length valid for its family (IPv4 0-32, IPv6 0-128, octets 0-255; RE2 safe).
The chart then fails the render, naming the value and the `kubectl get endpointslices -n default -l
kubernetes.io/service-name=kubernetes` command that lists the addresses, for: any IPv4 range shorter than
/24 (so `0.0.0.0/0` and `10.0.0.0/8`), any IPv6 range shorter than /64 (`::/0`), loopback, link-local and
cloud metadata (`169.254.0.0/16`, `fe80::/10`, and IPv4-mapped forms), and the unspecified address. There is
no override: a /32 per control-plane address is always possible, and a flag that re-opens the
`0.0.0.0/0` hole ADR 0012 rejects below would be the same hole with a switch. Values that worked before
(an OVH node IP `/32`, a `/32` ClusterIP, a `/24`) render byte-identically. In SaaS external mode an `except`
entry equal to its own parent cidr is skipped so the API server never receives a self-contradicting policy.

**D6 Chart version 0.4.0.** The chart changed defaults after the published 0.3.0: the default watch scope
(namespaced Role to ClusterRole, ADR 0011), the empty default API-server CIDRs and the failing offline
render, new schema keys and orchestrator env, and the multi-namespace budget deferral. `Chart.yaml`
`version` and `appVersion` move to `0.4.0` together with the pins in both READMEs (`--version`, image tag,
cosign identity), which `scripts/check-release-version.sh` keeps in lockstep. The upgrade live proof
(`check-scope-kind.sh` K7, `check-chart-upgrade-kind.sh`) installs the 0.3.0 chart from git ref `9b503b1`
(chart templates identical to the 0.3.0 release commit `5fa03a3`; only the schema and README moved) and
upgrades to 0.4.0. Nothing is tagged or published by this change.

## CNI matrix

| Environment | Status |
|---|---|
| kindnet | Proven (kind v0.29, kindnetd `v20250512-df8de77b`, Kubernetes v1.33.1, 1 control-plane + 2 workers, 2026-10-14): enforces NetworkPolicy; the auto-detected `/32` rules reach the API server from a worker; a wrong CIDR is reported unreachable. Enforcement still depends on the kind version; the lane prints `SKIPPED-ENFORCEMENT` instead of failing on a kindnet that does not enforce. |
| Calico | Proven (kind v0.29, Calico v3.29.3, Kubernetes v1.33.1, 1 control-plane + 2 workers, 2026-10-14): `scripts/check-env-kind.sh calico` E1-E7 pass; API-server egress works from a worker with the auto-detected ClusterIP and node-IP `/32` rules, a wrong CIDR is reported unreachable, cross-node pod-to-pod rules hold. |
| Cilium | **Proven with the shipped `CiliumNetworkPolicy`** (kind v0.29, Cilium chart 1.20.2, Kubernetes v1.33.1, 1 control-plane + 2 workers, 2026-10-14): `scripts/check-env-kind.sh cilium` passes E1-E7. The ipBlock rules alone fail on Cilium (below); the chart now also renders a `CiliumNetworkPolicy` (`toEntities: [kube-apiserver]`, TCP 443 and 6443) automatically when the cluster serves `cilium.io/v2`, and E2b shows that switching it off (`network.apiServer.ciliumEntities=false`) brings the failure back. Evidence of the failure without it: (kind v0.29, Cilium chart 1.20.2, Kubernetes v1.33.1, 1 control-plane + 2 workers, 2026-10-14). With the auto-detected rules (`10.96.0.1/32` and the control-plane node IP `/32` on 443 and 6443) the pod cannot reach the API server: `/health` reports `apiServer: unreachable`, and the Cilium agent drops the traffic with `Policy denied` towards identity `kube-apiserver` (reserved identity 7), not towards the node IP. A pod in a namespace without a NetworkPolicy reaches the same API server (HTTP 200), so the data path is fine. Cross-node ingress isolation (E4), evidence-log survival (E5) and Pod Security `restricted` (E7) pass on Cilium. See "Amendment 2026-10-14". The alternative named earlier (Cilium `policy-cidr-match-mode: nodes`) is not used and not proven. |
| k3s flannel / kube-router | OVH CP-NODEIP evidence: the node IP `/32` works; auto-detect renders that IP. |
| EKS / GKE / AKS | Documented, unproven: [docs/managed-cloud-checklist.md](../managed-cloud-checklist.md) lists what to check per cloud; the example values render and pass `kubeconform -strict` offline (`scripts/check-managed-cloud-render.sh`), and nothing has run on a managed cloud. Endpoints may move; the self-check reports it and `helm upgrade` re-detects. GKE Dataplane V2 and AKS Azure CNI powered by Cilium are Cilium-based: the Cilium row (D7) applies to them, unproven on those clouds. |

## Rejected alternatives

- **Offline fallback to a guessed list (10.96.0.1, 10.43.0.1, 10.100.0.1, 10.0.0.1).** Still broken on
  post-DNAT CNIs, and dishonest.
- **Allow 443/6443 to `0.0.0.0/0` minus private ranges.** Opens a second public-egress path from the
  pod, and with private ranges excluded it would block in-cluster API endpoints anyway.
- **Pre-install hook Job** (D2).

## Consequences

- Offline renders (`helm template`, `--dry-run=client`, Argo CD) need explicit `network.apiServer.cidrs`;
  in-repo offline callers get fixture values. `helm lint` informs but exits 0, so a CI that relies on lint
  alone will not catch a missing list.
- The Helm user needs read access to Service, EndpointSlice and Endpoints `default/kubernetes` for detection,
  and cluster-wide `roles` for the upgrade scope guard (ADR 0011). Without that read access install and
  upgrade stop with Helm's raw `error calling lookup ... forbidden`. Workaround for a namespaced Helm
  user: set `network.apiServer.cidrs` explicitly and set `namespace.watch` or `watch.mode`
  explicitly, which skips both lookups.
- Auto-detected endpoint IPs are a snapshot. Managed control planes can move; the self-check says so and
  `helm upgrade` fixes it.
- `network.kubernetesServiceCIDR` becomes a deprecated alias; an explicit value renders as before.

## Amendment 2026-10-14: CNI matrix evidence (environment proof lane)

`scripts/check-env-kind.sh <kindnet|calico|cilium>` runs the chart on a throwaway kind cluster with 1 control-plane
and 2 worker nodes (the orchestrator pinned to the first worker through the new `nodeSelector` value, the remediation
executor to the second), so API-server traffic and NetworkPolicy rules cross nodes. Scenarios E1-E7 are listed in the
script header. Pinned test-only dependencies: Cilium Helm chart 1.20.2 (the `.tgz` from `https://helm.cilium.io`,
sha256 `b2afd87b7f75f875f92a14559f14f59b7babbb479d968e3fd625a20bf30ec20e`, the digest the repo index lists; installed
from the verified file, no Helm repo state), Calico v3.29.3 (commit and manifest sha256 as in
`scripts/lib/kind-harness.sh`), kind node image `kindest/node:v1.33.1`. The matrix rows above carry the results.

**Evidence, Cilium 1.20.2 without the CiliumNetworkPolicy (E2 fails).** The orchestrator's NetworkPolicy `orbital-orchestrator-egress` allowed
`10.96.0.1/32` (the `kubernetes` ClusterIP) and `172.24.0.3/32` (the control-plane node, the only EndpointSlice address)
on TCP 443 and 6443. The orchestrator ran on a worker (`172.24.0.2`), the third node was `172.24.0.5`. Its `/health`
stayed `apiServer: unreachable` and the orchestrator logged `ERROR: Kubernetes API server unreachable`. On the
orchestrator's node the Cilium agent reported (`cilium-dbg monitor -t drop`):
`xx drop (Policy denied) ... identity 26391->kube-apiserver: 10.244.2.192:36410 -> 172.24.0.3:6443 tcp SYN`. The
destination is the node IP the policy lists, yet Cilium evaluates it as the reserved `kube-apiserver` identity
(`cilium-dbg identity list`: `7 reserved:kube-apiserver`, `reserved:remote-node`), which an `ipBlock` rule does not
select. Cilium config at the time: `policy-cidr-match-mode` unset (default), `enable-policy: default`. A pod in a
namespace with no NetworkPolicy fetched `https://10.96.0.1/version` with HTTP 200 in the same cluster. This confirms
the risk the matrix row named. The chart's own wrong-CIDR self-check (D4) did report the failure loudly, which is the
designed behaviour.

**D7 Cilium: an additive `CiliumNetworkPolicy` (OD-5, decided option a).** `network.apiServer.ciliumEntities` is
unset by default, which means automatic: when the cluster serves `cilium.io/v2` (`.Capabilities.APIVersions`), the
chart renders `<release>-apiserver-egress`, a `CiliumNetworkPolicy` that allows egress to
`toEntities: [kube-apiserver]` on TCP 443 and 6443 for the orchestrator pod, and for the remediation executor when
`remediation.enabled=true` (both read the API; no other pod gets it). `true` forces it (for example `helm template` for
a Cilium cluster, which cannot see the CRD, or Argo CD) and `false` never renders it. The value is read with `dig`, so
`helm upgrade --reuse-values` from a release without the key renders and means automatic. The policy is additive: the
`ipBlock` rules in the NetworkPolicies, the detection (D1-D4) and the self-check are unchanged, so every other CNI
renders and behaves as before, and a render without the CRD is byte-identical to the previous chart. Cilium unions
the two kinds of policy. No extra RBAC is needed for Orbital's runtime roles (it never reads policies); the Helm user
needs permission to create `ciliumnetworkpolicies.cilium.io`. Proven by `scripts/check-env-kind.sh cilium` (E2 passes;
E2b: with `ciliumEntities=false` the same cluster reports the API server unreachable again; E3 keeps the wrong-CIDR
negative by switching the policy off for that step). Rejected: documentation only (`policy-cidr-match-mode: nodes`),
because it changes a cluster-wide Cilium setting the chart does not own and a default install would still fail.
Note: a pod that already holds API connections keeps them when a policy is removed, and a pod that has reported
unreachable re-checks slowly, so the lane restarts the pod around the policy toggle.
