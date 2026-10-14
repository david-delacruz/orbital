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

The chart now defaults to the published `ghcr.io/volkz/orbital` image; the `--set image.*` flags below keep using the locally built image loaded into kind.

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
helm --kube-context kind-orbital-demo upgrade --install orbital charts/orbital -n orbital -f /tmp/orbital-values.yaml \
  --set image.repository=orbital-orchestrator-server --set-string image.tag=0.1.0
kubectl --context kind-orbital-demo wait --for=condition=Available deployment/orchestrator -n orbital --timeout=180s
```

For a real cluster, replace the `models.*.baseUrl`/`networkPolicy` values with your actual
local-triage and BYO-verdict model endpoints. See `charts/orbital/values.yaml` for every available field, including
`retention.maxAgeDays` (verdict evidence-log retention, default 90 days, `0` disables pruning).

### Watch scope

With no scope values Orbital watches every namespace except `kube-system`, `kube-public`,
`kube-node-lease` and its own, through a read-only ClusterRole (no secrets, no configmaps, no write
verbs). Exclusion is applied by Orbital, not by RBAC. Choose a narrower scope with:

- `watch.namespaces: [team-a, team-b]`: namespaced Roles only, the least-privilege mode.
- `watch.namespaceSelector: {team: payments}`: namespaces with those labels (still a ClusterRole).
- `namespace.watch: apps`: the single-namespace shape used before scopes existed, rendered unchanged.
- `watch.exclude`, `watch.includeSystemNamespaces`, `watch.includeReleaseNamespace` adjust the default.

Cost knobs: `orchestrator.maxNamespacesPerRun` (default 10 namespaces per orbit per tick make model
calls; the rest wait their turn), `orchestrator.maxRunSeconds` and `orchestrator.dailyCapMinTicks`.
A release that watched one namespace must choose on `helm upgrade`: `--set namespace.watch=<ns>` keeps
it, `--set watch.mode=all` widens it (the guard does not run under `helm template` or Argo CD).

### API-server egress

`helm install` and `helm upgrade` detect the API server addresses (the `kubernetes` Service ClusterIP
and the EndpointSlice endpoint IPs) and allow them in the NetworkPolicy; there is nothing to set.
Offline renders (`helm template`, `--dry-run=client`, Argo CD) fail until you pass
`network.apiServer.cidrs` (commands in `charts/orbital/README.md`, Network). `network.kubernetesServiceCIDR`
is deprecated but still honoured. A wrong value shows up in `GET /health` (`apiServer`), the orchestrator
log and a control-room banner.

| CNI / environment | Status |
|---|---|
| kind (kindnet) | proven on kind, 1 control-plane + 2 workers (`scripts/check-env-kind.sh kindnet`); NetworkPolicy enforcement depends on the kind version |
| Calico | proven on kind, single node and 1 + 2 nodes (`scripts/check-scope-kind.sh calico`, `scripts/check-env-kind.sh calico`): the endpoint IP is required after DNAT, auto-detect renders it |
| Cilium | **the default install cannot reach the API server** (kind, Cilium 1.20.2: ipBlock rules do not match the `kube-apiserver` identity; ADR 0012 has the evidence). A fix is pending a decision; candidates are Cilium `policy-cidr-match-mode: nodes` or a `CiliumNetworkPolicy` with `toEntities: [kube-apiserver]` (neither proven here yet). Cross-node isolation, the evidence log and Pod Security `restricted` pass on Cilium |
| k3s (flannel / kube-router) | the node IP `/32` works (OVH evidence); auto-detect renders it |
| EKS / GKE / AKS | unproven; see [managed-cloud-checklist.md](managed-cloud-checklist.md); endpoints can move, run `helm upgrade` again if they do |

### SaaS model (no local SLM)

With only an Anthropic API key, no in-cluster model is needed:

```bash
kubectl -n orbital create secret generic my-key --from-literal=api-key="$ANTHROPIC_API_KEY"
helm install orbital charts/orbital -n orbital --create-namespace --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key
```

Triage then runs on the same provider with a cheaper model, which means cluster data is sent to
that provider. See [model-providers.md](model-providers.md) for models, the egress rule, what leaves
the cluster, cost and troubleshooting.

### Remote clusters (optional)

One install can also watch other Kubernetes clusters read-only (a second k3s box over Tailscale, say). It is
off by default and changes nothing until `clusters:` is set. See [remote-clusters.md](remote-clusters.md) for the
setup, the token rotation, the blast radius and the manual checklist for a real box.

## 5. Open the UI

```bash
kubectl --context kind-orbital-demo port-forward -n orbital svc/orbital-server 18080:80
```

Then open `http://localhost:18080`. `GET /api/verdicts` lists verdicts directly if you'd rather
check via `curl`.

To reach the control room on a hostname, add login (HTTP Basic, or an SSO proxy that injects the
`X-Orbital-Auth` header) and an opt-in Ingress, see [control-room-access.md](control-room-access.md)
(design: [ADR 0015](decisions/0015-control-room-access.md)). All of it is off by default.

## 5a. First run

Right after install the control room says what Orbital is doing, not "all clear". Read it from the
UI right rail, or from the API:

```bash
curl -s http://localhost:18080/api/status      # same data as the "setup" field of /health
```

| State | What to do |
|---|---|
| `waiting_for_first_scan` | Wait a few minutes: orbits start 30 s apart, then run on the schedule. |
| `model_not_configured` | Set `models.byo.existingSecret` (Secret with key `api-key`) or `models.byo.apiKey`, then `helm upgrade`. |
| `model_rejected`, `model_out_of_credit` | Fix the key or provider, or top up the account. |
| `model_unreachable`, `model_rate_limited` | Check `models.byo.baseUrl` and its `networkPolicy`. |
| `kube_api_unreachable` | Run `helm upgrade` against the cluster to re-detect the API server addresses, or set `network.apiServer.cidrs` (see API-server egress). |
| `rbac_denied` | The status names the denied verb and resource: check the `orbit-workloads` Role and ClusterRole. |
| `daily_cap_reached` | Paused until 00:00 UTC; raise `orchestrator.maxUsdPerDay` to resume sooner. |
| `stale`, `investigations_failing`, `partially_degraded` | Check the orchestrator container log. |
| `nothing_found` | Healthy: it lists how many checks ran and what was read. |
| `healthy` | Running, with open verdicts to read. |

Remediation (Apply) is off by default; see the chart README for `remediation.enabled`.

## 6. Tear down

```bash
kind delete cluster --name orbital-demo
```

Never run a bare `kind delete cluster` (no `--name`) or a bare `kubectl`/`helm` command without
an explicit `--context`/`-n` — on a machine with other `kind` clusters present, an unscoped
command can target the wrong one.
