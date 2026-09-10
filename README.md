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
- **Chart** (`charts/orbital`) — one Helm install: RBAC (read-only, `get`/`list`/`watch` only),
  NetworkPolicy, orchestrator+server Deployment, evidence-log volume.

Every tool call an agent makes goes through a `TrustedToolRegistry`; every verdict is appended
to a hash-chained evidence log before it's delivered anywhere; text the agents read from the
cluster (labels, logs, events) is treated as data, never instructions.

## Prerequisites

- [Docker](https://www.docker.com/) (running)
- [`kind`](https://kind.sigs.k8s.io/)
- [`helm`](https://helm.sh/) (v3)
- [`kubectl`](https://kubernetes.io/docs/tasks/tools/)
- Node 22+
- [`pnpm`](https://pnpm.io/) 10+

## Quickstart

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
