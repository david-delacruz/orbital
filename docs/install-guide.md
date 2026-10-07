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
local-triage and BYO-verdict model endpoints, and set `namespace.watch` to the namespace you
want Orbital to observe. See `charts/orbital/values.yaml` for every available field, including
`retention.maxAgeDays` (verdict evidence-log retention, default 90 days, `0` disables pruning).

### SaaS model (no local SLM)

With only an Anthropic API key, no in-cluster model is needed:

```bash
kubectl -n orbital create secret generic my-key --from-literal=api-key="$ANTHROPIC_API_KEY"
helm install orbital charts/orbital -n orbital --create-namespace --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key
```

Triage then runs on the same provider with a cheaper model, which means cluster data is sent to
that provider. See [model-providers.md](model-providers.md) for models, the egress rule, what leaves
the cluster, cost and troubleshooting.

## 5. Open the UI

```bash
kubectl --context kind-orbital-demo port-forward -n orbital svc/orbital-server 18080:80
```

Then open `http://localhost:18080`. `GET /api/verdicts` lists verdicts directly if you'd rather
check via `curl`.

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
| `kube_api_unreachable` | Set `network.kubernetesServiceCIDR` to the API server `/32` (not needed on kind). |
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
