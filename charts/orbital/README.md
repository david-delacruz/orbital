# orbital Helm chart

Read-only AI agents in orbit around one Kubernetes cluster, correlated into explained verdicts.

## Prerequisites

- Helm 3.8 or newer (OCI registry support) and a `kubectl` context for the target cluster.
- A model endpoint. Either an OpenAI-compatible Service already running in the cluster (for
  example LiteLLM or Ollama), or a SaaS provider key (`--set models.byo.provider=anthropic`, see
  `values.yaml` and the repository's `docs/model-providers.md`).

## Install (about 60 seconds)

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
  kubernetesServiceCIDR: 10.96.0.1/32   # kind default; elsewhere: the `kubernetes` endpoint IP + /32
EOF
kubectl create namespace orbital
kubectl -n orbital create secret generic orbital-llm --from-literal=api-key="$LLM_API_KEY"
helm install orbital oci://ghcr.io/volkz/charts/orbital --version 0.2.0 -n orbital -f orbital-values.yaml \
  --set models.local.existingSecret=orbital-llm --set models.byo.existingSecret=orbital-llm
kubectl -n orbital port-forward svc/orbital-server 8080:80   # then open http://localhost:8080
```

Adjust the URLs and selectors to your model Service.

## Images

The chart defaults to `ghcr.io/volkz/orbital:<chart appVersion>` (amd64 and arm64). Override
`image.repository` / `image.tag` for a mirror or a locally imported image, or set `image.digest`
(`sha256:...`) to pull by digest. There is no `latest` tag; pin a version or digest.

While the GHCR packages are private, create a pull secret and reference it:

```bash
kubectl -n orbital create secret docker-registry ghcr-pull --docker-server=ghcr.io \
  --docker-username=<github-user> --docker-password=<token-with-read:packages>
helm install ... --set 'imagePullSecrets[0].name=ghcr-pull'
```

## Network

`network.kubernetesServiceCIDR` must be the API server endpoint (`/32`) on any cluster that is not
`kind`, otherwise the agents cannot reach the Kubernetes API:

```bash
kubectl get endpoints kubernetes -n default -o jsonpath='{.subsets[0].addresses[0].ip}'   # then append /32
```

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
| `kube_api_unreachable` | The NetworkPolicy blocks the Kubernetes API | Set `network.kubernetesServiceCIDR` (see Network) |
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

## Provenance

- Images and charts are built by `.github/workflows/release.yml` in `volkz/orbital` from a `vX.Y.Z`
  tag, only after the CI gate passes.
- The source repository is private, so the provenance identifies a repository and commit you cannot
  browse.
- Base image `node:22-alpine` is pinned by digest; the container runs as uid/gid 1000; the image is
  multi-arch (amd64 + arm64).
- An SBOM (SPDX) and SLSA provenance are attached to the image as OCI attestations.
- The image and the chart are signed with cosign keyless (Sigstore); the signing identity and commit
  SHA are recorded in the public Rekor transparency log.

```bash
cosign verify ghcr.io/volkz/orbital:0.2.0 \
  --certificate-identity https://github.com/volkz/orbital/.github/workflows/release.yml@refs/tags/v0.2.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign verify ghcr.io/volkz/charts/orbital:0.2.0 \
  --certificate-identity https://github.com/volkz/orbital/.github/workflows/release.yml@refs/tags/v0.2.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
docker buildx imagetools inspect ghcr.io/volkz/orbital:0.2.0 --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/volkz/orbital:0.2.0 --format '{{ json .Provenance }}'
```

There is no `latest` tag; pin a version or digest (`image.digest`).
