# Orbital

Read-only AI agents in orbits around one Kubernetes cluster, an orchestrator that correlates
their findings, and explained **verdicts** — what happened, timeline, evidence, what was
checked and ruled out, a recommendation, and blast radius — instead of raw alerts. Triage runs
on a local model; a BYO large model writes the final verdict. Ships as a single Helm install.

Full product story: [`docs/foundation-v0.1.md`](docs/foundation-v0.1.md).

## Architecture

- **Orbits** (`packages/orbit-workloads` today; Network/Identity/Posture planned for v1.1) —
  read-only, RBAC-scoped investigations against one plane of the cluster.
- **Orchestrator** (`packages/orchestrator`) — schedules orbit runs, correlates findings,
  writes verdicts to a hash-chained, append-only evidence log, delivers to Slack/webhook.
- **Server** (`packages/server`) — read-only HTTP + SSE API over the evidence log, serves the UI.
- **UI** (`packages/ui`) — React + Vite control room: an orbital view and per-verdict detail.
- **Chart** (`charts/orbital`) — one Helm install. RBAC for the orbits and the server is read-only
  (`get`/`list`/`watch`). The optional remediation executor is off by default
  (`remediation.enabled`, ADR 0010). When on, it is the only identity that can delete, only
  RoleBindings and ClusterRoleBindings, and only after human approval. Also NetworkPolicy,
  orchestrator+server Deployment, evidence-log volume.

One install can also watch other Kubernetes clusters, read-only, from the same control room
(`clusters:` in the chart values; off by default). See [`docs/remote-clusters.md`](docs/remote-clusters.md).

Every tool call an agent makes goes through a `TrustedToolRegistry`; every verdict is appended
to a hash-chained evidence log before it's delivered anywhere; text the agents read from the
cluster (labels, logs, events) is treated as data, never instructions.

## Prerequisites

Published chart:

- [`helm`](https://helm.sh/) 3.8+ (OCI registry support)
- [`kubectl`](https://kubernetes.io/docs/tasks/tools/) with a context for the target cluster

From source:

- [Docker](https://www.docker.com/) (running)
- [`kind`](https://kind.sigs.k8s.io/)
- [`helm`](https://helm.sh/) (v3)
- [`kubectl`](https://kubernetes.io/docs/tasks/tools/)
- Node 22+
- [`pnpm`](https://pnpm.io/) 10+

## Quickstart (published chart, ~60 seconds)

Needs Helm 3.8+, a kubectl context, and an OpenAI-compatible model Service already running in the
cluster (for example LiteLLM or Ollama). Adjust the URLs/selectors to that Service. The GHCR
packages are private: log in to the registry and create an image pull secret first (token over stdin; see
[`docs/customer-install.md`](docs/customer-install.md)).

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
helm install orbital oci://ghcr.io/volkz/charts/orbital --version 0.4.11 -n orbital -f orbital-values.yaml \
  --set models.local.existingSecret=orbital-llm --set models.byo.existingSecret=orbital-llm
kubectl -n orbital port-forward svc/orbital-server 8080:80   # then open http://localhost:8080
```

With only an Anthropic key and no in-cluster model, see
[`docs/model-providers.md`](docs/model-providers.md).

## Image provenance

Images and charts are built by `.github/workflows/release.yml` in `volkz/orbital` from a `vX.Y.Z`
tag, only after the CI gate passes. The source repository is private, so the provenance identifies a
repository and commit you cannot browse. The base image `node:22-alpine` is pinned by digest, the
container runs as uid/gid 1000, and the image is multi-arch (amd64 + arm64). An SBOM (SPDX) and
SLSA provenance are attached as OCI attestations. The image and the chart are signed with cosign
keyless (Sigstore); the signing identity and commit SHA are recorded in the public Rekor log.

```bash
cosign verify ghcr.io/volkz/orbital:0.4.11 \
  --certificate-identity https://github.com/volkz/orbital/.github/workflows/release.yml@refs/tags/v0.4.11 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign verify ghcr.io/volkz/charts/orbital:0.4.11 \
  --certificate-identity https://github.com/volkz/orbital/.github/workflows/release.yml@refs/tags/v0.4.11 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
docker buildx imagetools inspect ghcr.io/volkz/orbital:0.4.11 --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/volkz/orbital:0.4.11 --format '{{ json .Provenance }}'
```

There is no `latest` tag; pin a version or digest (`image.digest`). Maintainer runbook:
[`docs/releasing.md`](docs/releasing.md).

## Quickstart from source (kind demo)

```bash
git clone https://github.com/volkz/orbital.git
cd orbital
./scripts/demo.sh
```

This builds the two Docker images, stands up a local `kind` cluster named `orbital-demo`,
installs Orbital via Helm, plants 3 sample incidents, waits for verdicts, and opens the control
room UI in your browser — typically well under 10 minutes on a machine with Docker already
running. Set `ORBITAL_DEMO_KEEP_CLUSTER=1` to skip automatic teardown afterward.

For the manual, step-by-step path `scripts/demo.sh` automates (useful for a real, non-demo
install, or if you want to see each step individually), see
[`docs/install-guide.md`](docs/install-guide.md).

## Development

```bash
pnpm install
pnpm -r run build   # workspace packages resolve each other via package.json main/types
                     # (dist/), which is gitignored -- build once before typecheck/test
pnpm typecheck && pnpm lint && pnpm test
```

See `CLAUDE.md` for the full engineering hard-rules list (dependency discipline, read-only
agents, evidence-log invariants) and `plan_v1.md` for the phased v1 build plan.

## License

Apache License 2.0, see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) ([ADR 0014](docs/decisions/0014-license-apache-2.md)).
