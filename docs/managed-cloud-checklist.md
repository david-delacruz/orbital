# Managed Kubernetes checklist (EKS, GKE, AKS)

Orbital has not been run on a managed cloud. This checklist says what to check before you install, and marks
every row by how far it is proven:

- **verified here: offline render** - proven by `bash scripts/check-managed-cloud-render.sh`, which renders the
  example values in `scripts/fixtures/managed-cloud-values/{eks,gke,aks}.yaml` and validates them with
  `kubeconform -strict` against Kubernetes 1.30.0, 1.32.0 and 1.34.0. This proves the chart and the values are
  well-formed. It does not prove the cloud behaves as described.
- **verified here: kind lane** - proven on a throwaway kind cluster by `scripts/check-env-kind.sh` (Calico, Cilium,
  kindnet; 1 control-plane + 2 workers). A kind result says nothing about a managed control plane.
- **unverified: vendor doc** - taken from the vendor page linked in the row, not run by us. The links were checked
  for reachability (HTTP 200) on 2026-10-14; their content was not re-read for this document. Treat each as a
  question to answer on your cluster, not as a fact.

Read [ADR 0012](decisions/0012-api-server-egress-detection.md) first: Orbital's NetworkPolicy reaches the API
server through `ipBlock` rules built from the `default/kubernetes` EndpointSlice, and a CNI that gives the API
server a reserved identity may not match them.

## Before you install (all three clouds)

| # | Check | Status | How |
|---|---|---|---|
| 1 | Helm >= 3.8 and a kubeconfig that can read `default/kubernetes` (Service, EndpointSlice, Endpoints) and list `roles` cluster-wide | verified here: kind lane (the install does this lookup) | ADR 0012 Consequences; a namespaced Helm user sets `network.apiServer.cidrs` and `namespace.watch` explicitly |
| 2 | Chart values are well-formed for your Kubernetes version | verified here: offline render | `bash scripts/check-managed-cloud-render.sh` (1.30.0, 1.32.0, 1.34.0) |
| 3 | The image reaches the nodes | see [customer-install.md](customer-install.md) | pull secret in the release namespace, `--set 'imagePullSecrets[0].name=...'` |
| 4 | Node architecture: the release image is published for `linux/amd64` and `linux/arm64` | verified here: CI builds both (`.github/workflows/ci.yml`, job `image-arm64`) | pin a pool with `nodeSelector: { kubernetes.io/arch: arm64 }` if you mix architectures |
| 5 | Pod Security `restricted` admits both pods | verified here: kind lane E7 (namespace labelled `pod-security.kubernetes.io/enforce=restricted`, both Deployments Available) and offline render (non-root, `RuntimeDefault` seccomp, no privilege escalation, all capabilities dropped) | the cloud's own admission stack is unverified here |
| 6 | Egress to the model provider | see ADR 0008 and [model-providers.md](model-providers.md) | a SaaS model needs TCP 443 to public IPv4; the chart renders that rule with private ranges excluded; an in-cluster gateway needs `models.byo.networkPolicy.podSelector` / `namespaceSelector` instead |
| 7 | Scheduling | verified here: offline render and kind lane E1 | `nodeSelector`, `tolerations`, `affinity` (and `remediation.*`) in the chart values |
| 8 | Evidence-log storage | verified here: kind lane E5 (log survives pod deletion on kind's local-path class) | set `evidenceLog.persistence.storageClassName`; the volume is `ReadWriteOnce` and the Deployment strategy is `Recreate` |

## Per cloud

### Amazon EKS

| Topic | What to check | Status |
|---|---|---|
| NetworkPolicy enforcement | The default VPC CNI enforces NetworkPolicy only when its network policy agent is enabled; without it the policy objects exist but nothing is enforced (the wrong-CIDR self-check, E3, would then not fire). [vendor doc](https://docs.aws.amazon.com/eks/latest/userguide/cni-network-policy-configure.html) | unverified: vendor doc |
| API server in the EndpointSlice | EKS publishes the control-plane ENI addresses in `default/kubernetes`; they can move after control-plane maintenance. List them with `kubectl get endpointslices -n default -l kubernetes.io/service-name=kubernetes`, put one `/32` each in `network.apiServer.cidrs` for an offline render, and re-run `helm upgrade` after a change. | unverified: vendor doc |
| Does `ipBlock` match the API server | With the VPC CNI network policy agent the API server is an ordinary IP; expected to match. See ADR 0012 matrix. | unverified |
| Storage class | `gp3` through the EBS CSI driver (the example fixture). [vendor doc](https://docs.aws.amazon.com/eks/latest/userguide/ebs-csi.html) | fixture renders: verified here: offline render; the class existing on your cluster: unverified |
| Node architecture | Graviton pools are `arm64`; the example fixture pins `kubernetes.io/arch: arm64`. | fixture renders: verified here: offline render |
| Pod Security | [vendor doc](https://docs.aws.amazon.com/eks/latest/userguide/pod-security-standards.html) | unverified: vendor doc |
| Kubernetes versions | [vendor doc](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html) | unverified: vendor doc |

### Google GKE

| Topic | What to check | Status |
|---|---|---|
| NetworkPolicy enforcement | GKE enforces NetworkPolicy when it is enabled on the cluster, or always with Dataplane V2, which is Cilium-based. [network policy](https://cloud.google.com/kubernetes-engine/docs/how-to/network-policy), [Dataplane V2](https://cloud.google.com/kubernetes-engine/docs/concepts/dataplane-v2) | unverified: vendor doc |
| API server in the EndpointSlice | Read `default/kubernetes` as above. | unverified |
| Does `ipBlock` match the API server | On Dataplane V2 (Cilium) expect no: the chart then relies on its `CiliumNetworkPolicy` (`network.apiServer.ciliumEntities`, automatic when `cilium.io/v2` is served; set `true` for Argo CD or `helm template`). That policy is proven on kind with Cilium 1.20.2 (ADR 0012 D7), not on GKE. The offline render with the policy is covered by `check-managed-cloud-render.sh`. | verified here: offline render (policy renders); behaviour on GKE: unverified |
| Storage class | `standard-rwo` (Persistent Disk CSI, the example fixture). [vendor doc](https://cloud.google.com/kubernetes-engine/docs/how-to/persistent-volumes/gce-pd-csi-driver) | fixture renders: verified here: offline render; the class existing on your cluster: unverified |
| Tainted pools | Spot and dedicated pools are tainted; use `tolerations` (example in the fixture). | fixture renders: verified here: offline render |
| Pod Security | [vendor doc](https://cloud.google.com/kubernetes-engine/docs/how-to/podsecurityadmission) | unverified: vendor doc |
| Kubernetes versions | [vendor doc](https://cloud.google.com/kubernetes-engine/docs/release-schedule) | unverified: vendor doc |

### Azure AKS

| Topic | What to check | Status |
|---|---|---|
| NetworkPolicy enforcement | The cluster must be created with a network policy engine (Azure NPM, Calico, or Azure CNI powered by Cilium); it cannot be assumed. [network policies](https://learn.microsoft.com/en-us/azure/aks/use-network-policies), [Azure CNI powered by Cilium](https://learn.microsoft.com/en-us/azure/aks/azure-cni-powered-by-cilium) | unverified: vendor doc |
| API server in the EndpointSlice | Read `default/kubernetes` as above. | unverified |
| Does `ipBlock` match the API server | Depends on the engine. With the Cilium engine the chart relies on its `CiliumNetworkPolicy` (same value and caveats as GKE above, ADR 0012 D7); the offline render with it is covered by `check-managed-cloud-render.sh`. | verified here: offline render (policy renders); behaviour on AKS: unverified |
| Storage class | `managed-csi` (Azure Disk CSI, the example fixture). [vendor doc](https://learn.microsoft.com/en-us/azure/aks/azure-csi-disk-storage-provision) | fixture renders: verified here: offline render; the class existing on your cluster: unverified |
| Pod Security | [vendor doc](https://learn.microsoft.com/en-us/azure/aks/use-psa) | unverified: vendor doc |
| Kubernetes versions | [vendor doc](https://learn.microsoft.com/en-us/azure/aks/supported-kubernetes-versions) | unverified: vendor doc |

## After you install

1. `kubectl -n orbital rollout status deploy/orchestrator`
2. `kubectl -n orbital exec deploy/orchestrator -c server -- wget -qO- http://127.0.0.1:3000/health` and read
   `apiServer.state`: `ok` means the API-server egress rule matches on your CNI; `unreachable` names the value to fix
   (`network.apiServer.cidrs`, ADR 0012 D4).
3. If your CNI enforces NetworkPolicy, repeat step 2 after a deliberately wrong `network.apiServer.cidrs`
   (for example `192.0.2.1/32`) to confirm that enforcement is on, then restore the real list.
