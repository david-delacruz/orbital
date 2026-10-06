# 0007 — Read-only cluster reader in `packages/server`

Status: accepted, 2026-10-06.

## Context

The control room could only show what the agents had *written down*. Two enterprise needs
need live cluster state instead:

1. A **resource inventory** (which pods, deployments and services exist, and their health).
2. A per-verdict **re-check**: a human clicks once and sees the live state of every piece of
   evidence next to what the agent had saved, to validate a finding or confirm a fix.

`packages/server` reads only the evidence log today and has no Kubernetes client.

## Decision

Add `@kubernetes/client-node@^2.0.0` (the version already pinned by ADR 0003 for the
orbits, so the lockfile gains no new resolution) as a runtime dependency of `packages/server`,
used by one small `ClusterReader` that exposes exactly:

- `inventory()` — list pods, deployments, services in the watched namespace.
- `observe(ref)` — one `read`/`list` of a fixed set of kinds for a validated evidence ref.

Properties that keep this inside the project's read-only rule:

- Only `get`/`list` calls, in code and in RBAC. The server shares the `orbit-workloads`
  ServiceAccount with the orchestrator in the same pod, so **no new RBAC and no new egress**
  are introduced; the existing Role already grants these verbs and the existing NetworkPolicy
  already allows the API server.
- Evidence refs are model output built from cluster text, so they are untrusted: the kind comes
  from a fixed table, the name must be a plain Kubernetes name, and the namespace must equal the
  configured watch namespace. Nothing else is ever read (no Secrets, no logs).
- Responses are small normalised summaries: no env vars, annotations, or full specs leave the
  server.
- Tests enumerate the reader's API surface against the write-verb denylist, like the tool
  registry does for agents.

## Rejected alternatives

- **Proxy through the orchestrator container.** Keeps the server free of cluster access, but
  the server container already mounts the same ServiceAccount token, so it removes no privilege;
  it would add an HTTP surface to a component that has none today, a NetworkPolicy ingress rule
  and a new failure mode, for no security gain.
- **Import `@orbital/orbit-workloads`.** Reuses `createKubeClients`, but drags the model client
  and prompt code into the public-facing server image path for one factory function.
- **Re-run the LLM investigation on click.** Slow, billed, non-deterministic and steerable by
  cluster text. A deterministic read-and-compare is cheaper and cannot be talked into anything.
- **Shell out to `kubectl`.** Rejected for the reasons in ADR 0003.
