# Orbital

Read-only AI agents in orbits around one Kubernetes cluster, an orchestrator that correlates
their findings, and explained **verdicts** — what happened, timeline, evidence, what was
checked and ruled out, a recommendation, and blast radius — instead of raw alerts. Triage runs
on a local model; a BYO large model writes the final verdict. Ships as a single Helm install.

Full product story: [`docs/foundation-v0.1.md`](docs/foundation-v0.1.md).

## Architecture

- **Orbits** (`packages/orbit-workloads`, `orbit-network`, `orbit-identity`, `orbit-posture`) —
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

## Quickstart (one command)

You need a cluster whose CNI enforces NetworkPolicy, `kubectl` with a context for it, Helm 3.8+ (not needed for Argo
CD), an Anthropic API key, and a GitHub user the maintainer has granted Read on the two Orbital packages, with a classic
token that has only `read:packages`. The install kit is `orbital-bootstrap.sh`, `create-pull-secret.sh` and
`orbital-samples.yaml` (`scripts/customer/`), kept in the same folder.

**With Helm.** One command creates the namespace, the image pull Secret and the model key Secret, then installs the
chart and waits for the pods. It asks for the token and the key without echoing them:

```bash
bash orbital-bootstrap.sh --context <kube-context> --github-user <github-user> --with-samples
kubectl -n orbital port-forward svc/orbital-server 8080:80   # then open http://localhost:8080 and log in as orbital
kubectl -n orbital get secret orbital-read-auth -o jsonpath='{.data.password}' | base64 -d; echo   # the password
```

`--with-samples` adds seven harmless sample incidents in a namespace of their own (`orbital-samples`: a crash loop, an
over-broad Role, a cross-namespace binding, open egress and more; nothing privileged, nothing cluster-wide), so the
first scan has something to explain. Remove them with `kubectl delete -f orbital-samples.yaml`. The control room is
behind a login (user `orbital`, a random password the script stores in the Secret `orbital-read-auth`), which also
turns on "Scan all".

**With Argo CD.** The same command with `--argocd` also registers the OCI chart repository in Argo CD and writes
`orbital-application.yaml` (no secrets in it) with the API server addresses filled in. Commit it to your GitOps
repository, or add `--apply` to apply it now. Details and the manual equivalent: [`docs/install-argocd.md`](docs/install-argocd.md).

```bash
bash orbital-bootstrap.sh --context <kube-context> --github-user <github-user> --argocd
```

The first scan starts as soon as the pod is up, and the control room's status panel says what Orbital is doing until
the first verdict. On a cluster with many namespaces, the daily spend cap can leave some for later scans; "Scan all"
continues with the ones not visited yet. Cluster data (pod specs, events, RBAC objects, pod logs with best-effort secret redaction) is sent to
the model provider; to keep triage in the cluster, see [`docs/model-providers.md`](docs/model-providers.md). OpenAI
works with `--provider openai --model <id>`.

The same install by hand (each step on its own, an in-cluster LiteLLM or Ollama, token rotation, signature checks):
[`docs/customer-install.md`](docs/customer-install.md). The resulting install command is:

```bash
helm install orbital oci://ghcr.io/david-delacruz/charts/orbital --version 0.7.0 -n orbital -f orbital-values.yaml
```

## Image provenance

Images and charts are built by `.github/workflows/release.yml` in `david-delacruz/orbital` from a `vX.Y.Z`
tag, only after the CI gate passes. The source repository is private, so the provenance identifies a
repository and commit you cannot browse. The base image `node:22-alpine` is pinned by digest, the
container runs as uid/gid 1000, and the image is multi-arch (amd64 + arm64). An SBOM (SPDX) and
SLSA provenance are attached as OCI attestations. The image and the chart are signed with cosign
keyless (Sigstore); the signing identity and commit SHA are recorded in the public Rekor log.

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

There is no `latest` tag; pin a version or digest (`image.digest`). Maintainer runbook:
[`docs/releasing.md`](docs/releasing.md).

## Quickstart from source (kind demo)

```bash
git clone https://github.com/david-delacruz/orbital.git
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

Orbital Beta Evaluation License (proprietary; internal evaluation only, no redistribution), see [`LICENSE`](LICENSE)
and [`NOTICE`](NOTICE) ([ADR 0018](docs/decisions/0018-beta-evaluation-license.md)). Versions 0.6.0 and earlier were
Apache License 2.0.
