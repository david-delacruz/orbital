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
