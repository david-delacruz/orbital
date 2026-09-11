# 0003 — @kubernetes/client-node for read-only workloads-orbit tools

Status: accepted, 2026-09-09.

## Context

Phase 2 (`plan_v1.md`) requires six read-only Kubernetes API calls (list pods, list
deployments, list events, read pod logs tail, list namespaced role bindings, list cluster
role bindings) from `packages/orbit-workloads`, each wrapped as a `ToolHandler` registered
through `packages/core`'s existing `TrustedToolRegistry`. `plan_v1.md` line 52 already names
`@kubernetes/client-node` directly, which this ADR formalizes as a project dependency
decision with its rejected alternatives recorded, per the project's "any new dependency
needs a `docs/decisions/` entry" hard rule (the rule has no "already named in plan_v1.md"
exception).

## Decision

Add `@kubernetes/client-node@^2.0.0` (latest published stable release; verified via `npm
view @kubernetes/client-node dist-tags` on 2026-09-09, and by downloading and inspecting the
real tarball's generated API surface) as a new runtime dependency of
`packages/orbit-workloads`. `KubeConfig.loadFromDefault()`/`.makeApiClient(CoreV1Api |
AppsV1Api | RbacAuthorizationV1Api)` constructs typed API clients; each tool handler wraps
exactly one narrow read call (e.g. `core.listNamespacedPod({ namespace })`).

## Rejected alternatives

- **Shell out to `kubectl`** (spawn `kubectl get pods -n <ns> -o json`, parse stdout):
  rejected because it introduces a child-process dependency for every tool call, loses
  compile-time type safety on response shapes (would require hand-written types for every
  K8s resource this phase reads), cannot express a genuinely bounded `--tail`-only log read
  without re-deriving `@kubernetes/client-node`'s own `tailLines` parameter by hand, and —
  most importantly for a project whose entire premise is a provably read-only agent —
  requires careful shell-argument sanitization of namespace/pod names to avoid command-
  injection surface that a typed, parameterized API client call does not have at all.
- **Hand-rolled REST client** (raw `fetch`/`https` against the K8s API server, manual
  kubeconfig parsing, manual TLS/auth handling): rejected because it reimplements
  substantial, security-sensitive plumbing (kubeconfig auth-provider support for
  exec-plugin/OIDC/cloud-provider auth, which `@kubernetes/client-node`'s `KubeConfig`
  already handles) for no benefit over the already-typed, CNCF-maintained official client
  `plan_v1.md` already names.

`@kubernetes/client-node@2.0.0`'s real API is object-param-based
(`method({ namespace, ... })`) and returns the parsed response body directly as a
`Promise<T>` — a materially different, incompatible calling convention from older
client-node versions; this was verified directly against the published tarball this
session, not assumed.

## Consequences

- **Positive:** typed responses for every K8s resource this phase reads; kubeconfig/auth
  handling delegated to a maintained, widely-used library; no shell-injection surface for
  namespace/pod-name parameters.
- **Negative:** `packages/orbit-workloads` now carries a real, non-trivial dependency
  surface (the generated client is large); mitigated by only ever constructing 3 of its many
  API classes (`CoreV1Api`, `AppsV1Api`, `RbacAuthorizationV1Api`) and calling exactly 6 of
  its methods.
- **Alternatives considered:** `kubectl` shell-out, hand-rolled REST client (both rejected
  above).

## Addendum — packages/orchestrator

`packages/orchestrator`'s new `src/remediation/` subsystem (this plan) also depends on
`@kubernetes/client-node@^2.0.0` for the identical reasons already accepted in this ADR (typed
client, no shell-injection surface) — same library, new consuming package, no new alternatives
evaluated.
