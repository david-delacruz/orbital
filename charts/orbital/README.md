# orbital Helm chart

Read-only AI agents in orbit around one Kubernetes cluster, correlated into explained verdicts.

## Prerequisites

- Helm 3.8 or newer (OCI registry support) and a `kubectl` context for the target cluster.
- A model endpoint. Either an OpenAI-compatible Service already running in the cluster (for
  example LiteLLM or Ollama), or a SaaS provider key (`--set models.byo.provider=anthropic`, see
  `values.yaml` and the repository's `docs/model-providers.md`).

## Install

Fastest: the install kit's `orbital-bootstrap.sh` creates the namespace, the pull Secret and the model key Secret and
runs the install (`--argocd` writes an Argo CD Application instead). See the repository README's quickstart.

With an Anthropic key, by hand (pull secret: see Images below):

```bash
kubectl create namespace orbital
kubectl -n orbital create secret generic orbital-model-key --from-file=api-key=/dev/stdin <<<"$ANTHROPIC_API_KEY"
helm install orbital oci://ghcr.io/david-delacruz/charts/orbital --version 0.7.0 -n orbital \
  --set models.byo.provider=anthropic --set models.byo.existingSecret=orbital-model-key \
  --set 'imagePullSecrets[0].name=ghcr-pull'
```

With an OpenAI-compatible Service in the cluster (LiteLLM, Ollama):

```bash
cat > orbital-values.yaml <<'EOF'
models:
  local:
    baseUrl: http://litellm.models.svc.cluster.local:4000/v1
    networkPolicy: { podSelector: { app: litellm }, namespaceSelector: { kubernetes.io/metadata.name: models }, port: 4000 }
  byo:
    baseUrl: http://litellm.models.svc.cluster.local:4000/v1
    networkPolicy: { podSelector: { app: litellm }, namespaceSelector: { kubernetes.io/metadata.name: models }, port: 4000 }
network:
  apiServer: { cidrs: [] }   # auto-detected on helm install/upgrade; set it for helm template, Argo CD and other offline renders
EOF
kubectl create namespace orbital
kubectl -n orbital create secret generic orbital-llm --from-literal=api-key="$LLM_API_KEY"
helm install orbital oci://ghcr.io/david-delacruz/charts/orbital --version 0.7.0 -n orbital -f orbital-values.yaml \
  --set models.local.existingSecret=orbital-llm --set models.byo.existingSecret=orbital-llm
kubectl -n orbital port-forward svc/orbital-server 8080:80   # then open http://localhost:8080
```

Adjust the URLs and selectors to your model Service.

## Images

The chart defaults to `ghcr.io/david-delacruz/orbital:<chart appVersion>` (amd64 and arm64). Override
`image.repository` / `image.tag` for a mirror or a locally imported image, or set `image.digest`
(`sha256:...`) to pull by digest. There is no `latest` tag; pin a version or digest.

The GHCR packages are private. Create a pull secret with the install-kit helper `create-pull-secret.sh` (it is not
part of the chart; see `docs/customer-install.md` in the repository), which reads the token from stdin so it never
lands on a command line or in shell history, and reference the Secret:

```bash
read -rs TOKEN   # paste a classic PAT with only read:packages; not echoed, not in the shell history
export ORBITAL_PULL_USER=<github-user>
printf %s "$TOKEN" | bash create-pull-secret.sh --context <kube-context> --namespace orbital
helm install ... --set 'imagePullSecrets[0].name=ghcr-pull'
```

## Control-room access

Off by default: no Ingress is created and the NetworkPolicy admits nothing from outside the pod. Two opt-in values
turn on login and exposure (design: `docs/decisions/0015-control-room-access.md`, guide:
`docs/control-room-access.md`):

- `server.readAuth.enabled=true` makes the server answer 401 to every request except `GET /health` (which then returns
  only `{"status":"ok"}`) unless it carries HTTP Basic credentials from the Secret `server.readAuth.basic.existingSecret`
  (keys `username` and `password`, password at least 16 characters) or the `X-Orbital-Auth` token
  (`server.auth.existingSecret`, e.g. injected by an SSO proxy). A valid Basic login also authorizes same-origin
  apply/approve requests.
- `ingress.enabled=true` renders a controller-agnostic `networking.k8s.io/v1` Ingress. It fails to render unless read
  auth is on, `ingress.host` is set, both `ingress.networkPolicy.namespaceSelector` and `.podSelector` name the ingress
  controller (the NetworkPolicy then admits only those pods on `server.port`), and `ingress.tls` is set (or
  `ingress.tlsTerminatedUpstream=true` states that TLS ends at a load balancer in front of the controller).

## Network

The NetworkPolicy lets the pods reach the Kubernetes API server. `helm install` and `helm upgrade`
detect the addresses themselves: the `kubernetes` Service ClusterIP plus the real endpoint IPs from its
EndpointSlice (Calico and k3s kube-router match the endpoint IP after DNAT, so the ClusterIP alone is
blocked there). Nothing to set on a normal install.

Renders that cannot read the cluster (`helm template`, `--dry-run=client`, Argo CD and other GitOps
tools) fail with a message until you list the addresses (`helm lint` only prints the same message as
`[INFO] Fail:` and exits 0, so it does not catch this):

```bash
kubectl get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}'
kubectl get endpointslice kubernetes -n default -o jsonpath='{.endpoints[*].addresses[*]}'
# helm ... --set 'network.apiServer.cidrs={<clusterIP>/32,<endpointIP>/32}'   (IPv6: /128)
```

The Helm user needs read access to the `default/kubernetes` Service and EndpointSlice (and Endpoints)
for detection, and cluster-wide `roles` read access for the upgrade scope guard. A namespaced Helm user
without it gets Helm's raw `error calling lookup ... forbidden`; set `network.apiServer.cidrs` and set
`namespace.watch` or `watch.mode` explicitly to skip both lookups.

`network.kubernetesServiceCIDR` (a single value) still works, alone, exactly as before, but is
deprecated; setting it together with `network.apiServer.cidrs` fails the render. If your control plane
IPs change (for example EKS), run `helm upgrade` again. A wrong value is loud: `GET /health` carries
`apiServer: {state, hint}` (always HTTP 200), the orchestrator logs `ERROR: Kubernetes API server
unreachable`, and the control room shows a banner.

On Cilium the ipBlock rules alone do not match the API server (Cilium gives it the reserved `kube-apiserver`
identity), so the chart also renders a `CiliumNetworkPolicy` (`toEntities: [kube-apiserver]`, TCP 443 and 6443) for the
orchestrator pod and, when enabled, the remediation executor. `network.apiServer.ciliumEntities` is unset by default =
automatic: it renders when the cluster serves `cilium.io/v2`. Set `true` to force it (offline renders such as
`helm template` or Argo CD cannot see the CRD; the Helm user then needs permission to create
`ciliumnetworkpolicies.cilium.io`) or `false` to never render it. The ipBlock rules stay for every other CNI.
Proven on kind with Cilium 1.20.2 (ADR 0012, D7).

## Scheduling

By default the pods have no placement constraint. To land them on a worker pool, tolerate a tainted one, or pin an
architecture, set `nodeSelector`, `tolerations` and `affinity` (the orchestrator pod: orchestrator + server) and
`remediation.nodeSelector`, `remediation.tolerations` and `remediation.affinity` (the remediation-executor pod, only
when `remediation.enabled=true`). Empty values render nothing. Per-cloud examples are in
[docs/managed-cloud-checklist.md](../../docs/managed-cloud-checklist.md).

```bash
helm install orbital ... --set-string 'nodeSelector.kubernetes\.io/arch=arm64' \
  --set-json 'tolerations=[{"key":"dedicated","operator":"Equal","value":"orbital","effect":"NoSchedule"}]'
```

## Watch scope

By default Orbital watches every namespace except `kube-system`, `kube-public`, `kube-node-lease` and
its own, through a read-only (get/list/watch) ClusterRole `<release>-orbit-workloads-scope`: pods,
`pods/log`, events, services, deployments, roles, rolebindings, networkpolicies and namespaces; never
secrets or configmaps. Exclusion is applied by Orbital, not by RBAC; use `watch.namespaces` for a real
boundary.

| Values | Scope | RBAC |
|---|---|---|
| nothing (default) | all namespaces except the system ones and the release namespace; `watch.exclude`, `watch.includeSystemNamespaces`, `watch.includeReleaseNamespace` adjust it | read-only ClusterRole |
| `watch.namespaces: [a, b]` | exactly those (they must exist) | namespaced Roles only: the least-privilege mode |
| `watch.namespaceSelector: {team: x}` | namespaces with those labels | read-only ClusterRole (the label filter is not an RBAC boundary) |
| `namespace.watch: apps` | one namespace, the pre-scope shape, rendered exactly as before | one Role |

Cost stays bounded with N namespaces: each orbit run visits least-recently-visited namespaces first,
at most `orchestrator.maxNamespacesPerRun` (default 10) of them make model calls, a per-run wall-clock
budget (`orchestrator.maxRunSeconds`, default 80% of `scheduleIntervalMs`, at least 60 s) defers the
rest, an orbit never starts a run while its previous one is still going, and the per-run spend cap is
clamped to `maxUsdPerDay / (dailyCapMinTicks x 4)`. Reaching that per-run cap defers the remaining namespaces and kinds to the next scan without any Inconclusive record or Slack/webhook message (one log line, counts in the status).

Upgrading a release that watched a single namespace to the new default fails the render and names
both ways out: `--set namespace.watch=<ns>` keeps the scope, `--set watch.mode=all` widens it. The
guard only runs on a real `helm upgrade` (or `--dry-run=server`); `helm template`, `--dry-run=client`
and Argo CD never trigger it. With `--reuse-values`, clear a stored value with
`--set-string namespace.watch=` (`=null` does not clear it). Remediation write RBAC is never widened:
in `all` and `selector` modes the namespaced RoleBinding delete is unavailable (403).

## First run

The control room right rail says what Orbital is doing instead of an unconditional "all clear". The
same data is on `GET /api/status` (and as the `setup` field of `/health`):

```bash
kubectl -n orbital port-forward svc/orbital-server 8080:80 &
curl -s http://localhost:8080/api/status
```

| State | Meaning | What to do |
|---|---|---|
| `waiting_for_first_scan` | No orbit has finished a run yet | Wait a few minutes after install |
| `model_not_configured` | No model API key | Set `models.byo.existingSecret` (key `api-key`) or `models.byo.apiKey`, then `helm upgrade` |
| `model_rejected` / `model_out_of_credit` | The provider refused the key / the account is empty | Check the key and provider, or top up |
| `model_unreachable` / `model_rate_limited` | The model endpoint did not answer / is throttling | Check `models.byo.baseUrl` and its `networkPolicy` |
| `kube_api_unreachable` | The NetworkPolicy blocks the Kubernetes API | Run `helm upgrade` against the cluster to re-detect, or set `network.apiServer.cidrs` (see Network) |
| `rbac_denied` | A read was denied; the verb and resource are named | Check the Role and ClusterRole `orbit-workloads` |
| `daily_cap_reached` | Spend cap hit; paused until 00:00 UTC | Raise `orchestrator.maxUsdPerDay` |
| `stale` | The orchestrator has not reported on schedule | Check the orchestrator container |
| `investigations_failing` / `partially_degraded` | Most / some checks did not complete | Check the orchestrator log |
| `nothing_found` | Every orbit ran and found nothing; says how many checks and what was read | Nothing |
| `healthy` | Running, with open verdicts | Read the verdicts |

Status text is a fixed set of sentences: nothing read from the cluster is ever shown in it.

## Remediation (optional)

Off by default: a default install has no workload that can create, change or delete cluster
objects, and verdicts list proposed manifests as text. Opt in with `--set remediation.enabled=true`.

| Value | Default | Effect |
|---|---|---|
| `remediation.enabled` | `false` | Renders the `remediation-executor` Pod, its ServiceAccount and RBAC, and the apply endpoints and buttons |
| `remediation.rbac.clusterRoleBindings` | `true` | `false` removes the cluster-wide `delete` on ClusterRoleBindings |
| `remediation.rbac.resourceNames` | `[]` | A non-empty list limits `delete` to bindings with those names |

Blast radius: When `remediation.enabled=true`, the `orbital-remediation` ServiceAccount (release
namespace) can `get` and `delete` any RoleBinding in the watch namespace and, unless
`remediation.rbac.clusterRoleBindings=false`, any ClusterRoleBinding in the cluster, including
system bindings. Deleting a binding is reversible only by re-creating it. Deletion happens only
after a human approves a verdict-specific action naming one binding. Restrict further with
`remediation.rbac.resourceNames`. Recommended for new opt-ins: `clusterRoleBindings=false` or
`resourceNames`.

Upgrading from chart 0.2.x: `remediation.enabled` now defaults to `false`, so `helm upgrade`
without it removes the executor and its RBAC (privilege only goes down) and NOTES says so. To keep
Apply, upgrade with `--set remediation.enabled=true` or put `remediation: { enabled: true }` in your
values file. See `docs/decisions/0010-remediation-opt-in-and-first-run-status.md`.

Upgrading from chart 0.3.x (0.4.0 changes defaults, ADR 0011 and 0012):

- The default watch scope is now every non-system namespace, read through a `get`/`list`/`watch`
  ClusterRole (0.3.x watched only the release namespace through a Role). `helm upgrade` of a release
  that still has the old Role stops with a message until you choose: `--set namespace.watch=<ns>` keeps
  today's scope, `--set watch.mode=all` widens it. With `--reuse-values`, clear a stored
  `namespace.watch` with `--set-string namespace.watch=`.
- `network.kubernetesServiceCIDR` no longer defaults to kind's `10.96.0.1/32`. `helm install` and
  `helm upgrade` detect the API server addresses; `helm template`, `--dry-run=client` and Argo CD fail
  until `network.apiServer.cidrs` lists them. An existing `kubernetesServiceCIDR` keeps working as before.
- New keys: `watch.*`, `network.apiServer.cidrs`, `orchestrator.maxNamespacesPerRun` and the run-time
  budget (see `values.yaml`). A per-run budget halt in a multi-namespace scope is now a deferral, not an
  Inconclusive verdict.

## Remote clusters (optional)

Set `clusters:` to also observe other Kubernetes clusters, read-only, from this one (ADR 0013, `docs/remote-clusters.md`). The default is empty: nothing is rendered and the install is byte-identical to one without the feature.

- Each entry names a remote API server (`https://host[:port]`), the namespaces to watch (1-5), a daily spend cap, and an EXISTING Secret with exactly two keys, `token` and `ca.crt`. The Secret is mounted as files in both containers with `optional: true`, so a missing Secret only marks that cluster `credential-missing`. No token, kubeconfig or `skipTLSVerify` can be put in values (the schema rejects them).
- Apply `docs/remote-clusters/orbital-remote-reader.yaml` on the REMOTE cluster by hand, plus one RoleBinding per watched namespace. Its token is read-only but can read pod logs and pod specs (plaintext `env` values included).
- `server` must be an IP literal (a DNS name fails the render: the egress rule can only allow an IP); use `tlsServerName` when the certificate names something else.
- `networkPolicy.cidr` is ONE host (`/32`) and must be the host in `server`; the chart adds exactly one egress rule per remote cluster for that host and port. A Tailscale address (100.64.0.0/10) is fine here; the SaaS model rule still excludes the whole range.
- The remote daily caps must sum to less than `orchestrator.maxUsdPerDay`, so the local cluster keeps a reserve. Remote verdicts never offer Apply.
- Removing a cluster: edit `clusters: []` in the values file (`-f`), or pass `--set-json 'clusters=[]'`. `--reuse-values --set clusters=null` is a NO-OP under Helm 3.16 (exit 0, `helm get values` shows the cluster gone, but the ConfigMap, the egress rule and the Secret mounts stay), the same class as `namespace.watch=null` above. Verify with `helm get values -a` and `helm get manifest`.

## Provenance

- Images and charts are built by `.github/workflows/release.yml` in `david-delacruz/orbital` from a `vX.Y.Z`
  tag, only after the CI gate passes.
- The source repository is private, so the provenance identifies a repository and commit you cannot
  browse.
- Base image `node:22-alpine` is pinned by digest; the container runs as uid/gid 1000; the image is
  multi-arch (amd64 + arm64).
- An SBOM (SPDX) and SLSA provenance are attached to the image as OCI attestations.
- The image and the chart are signed with cosign keyless (Sigstore); the signing identity and commit
  SHA are recorded in the public Rekor transparency log.

```bash
cosign verify ghcr.io/david-delacruz/orbital:0.7.0 \
  --certificate-identity https://github.com/david-delacruz/orbital/.github/workflows/release.yml@refs/tags/v0.7.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign verify ghcr.io/david-delacruz/charts/orbital:0.7.0 \
  --certificate-identity https://github.com/david-delacruz/orbital/.github/workflows/release.yml@refs/tags/v0.7.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
docker buildx imagetools inspect ghcr.io/david-delacruz/orbital:0.7.0 --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/david-delacruz/orbital:0.7.0 --format '{{ json .Provenance }}'
```

There is no `latest` tag; pin a version or digest (`image.digest`).
