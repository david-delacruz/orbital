# 0010 — Remediation opt-in and first-run status

Status: accepted, 2026-10-08.

## Context

Orbital agents are read-only, but the chart also shipped a separate remediation executor (a Pod with
its own ServiceAccount) whose RBAC grants `get, delete` on RoleBindings and ClusterRoleBindings. A
fresh `helm install` therefore contained the only write-capable workload, plus apply endpoints and
Apply buttons, even for users who never asked for remediation. Separately, the control room could
say "Nothing needs your attention" when the system had not scanned yet, had no model key, or was
denied by RBAC, and a Kubernetes 403 was reported as "the model provider rejected the credentials".

The decisions below make remediation opt-in and make the first minutes of an install honest.

## Decision

**Remediation is opt-in (D1).** `remediation.enabled: false` is the chart default. When off, the
chart renders none of: Deployment `remediation-executor`, ServiceAccount `orbital-remediation`,
Role/RoleBinding `orbital-remediation`, ClusterRole/ClusterRoleBinding
`<release>-orbital-remediation-cluster`, Service `orbital-remediation-internal`, NetworkPolicy
`<release>-remediation-network`, Service `orbital-orchestrator-internal`, the orchestrator egress
rule to the executor, the orchestrator ingress rule from it, or `ORBITAL_REMEDIATION_BASE_URL`.
When on, the render is byte-identical to the previous release plus one env line per container.
Chart 0.2.0 to 0.3.0 is a breaking default change (D10).

**Discovery by env flag and `/api/meta` (D2).** The chart always renders
`ORBITAL_REMEDIATION_ENABLED` (`"true"` or `"false"`) on both the `orchestrator` and `server`
containers. Code treats only the exact string `true` as enabled; anything else is disabled (fail
closed). The UI learns it from `GET /api/meta` as `remediation: { enabled: boolean }`. Rejected:
inferring the toggle from the presence of `ORBITAL_REMEDIATION_BASE_URL` (implicit, and the
orchestrator needs its own signal anyway).

**Disabled endpoints answer 404 (D3).** With remediation disabled, `POST /api/verdicts/:id/apply`,
`POST /api/verdicts/:id/apply/respond`, `GET /api/approvals/:id/confirm` and
`POST /api/approvals/:id/respond` answer `404 {"error":"remediation_disabled"}` and never call
`fetch`. A controller-level `RemediationEnabledGuard` does this and runs after the global
`MutationAuthGuard`, so unauthenticated mutations still get 401 first. The orchestrator internal
listener refuses `POST /internal/audit-events` with 404 when disabled. Rejected: a dynamic Nest
module (`AppModule.forRoot(env)`), which is more code and breaks the static `AppModule` import used
by the integration spec.

**OVH migration fails safe (D4).** The live OVH install keeps remediation on through an explicit
`remediation: { enabled: true }` in its values file (`k8s-apps`), added by the operator as a
separate task; this repo never writes there. If `upgrade.sh` runs before that edit, the upgrade
removes the executor and its RBAC. That fails safe (privilege only goes down), and NOTES prints an
explicit "remediation-executor was removed" notice found with `lookup`. Offline render parity
(the real values file with the opt-in versus the previous chart) is part of
`scripts/check-chart-render.sh`.

**Scoping and blast radius when on (D5).** `remediation.rbac.clusterRoleBindings` (default `true`,
today's behaviour) controls whether the cluster-wide `get, delete` on `clusterrolebindings` is
rendered. A non-empty `remediation.rbac.resourceNames` adds `resourceNames` to both remediation
rules. The executor's verbs stay exactly `get` and `delete`, only on `rolebindings` (watch
namespace) and `clusterrolebindings`. Blast radius: When `remediation.enabled=true`, the
`orbital-remediation` ServiceAccount (release namespace) can `get` and `delete` any RoleBinding in
the watch namespace and, unless `remediation.rbac.clusterRoleBindings=false`, any ClusterRoleBinding
in the cluster, including system bindings. Deleting a binding is reversible only by re-creating it.
Deletion happens only after a human approves a verdict-specific action naming one binding.
Restrict further with `remediation.rbac.resourceNames`.

**Tick summaries and a closed cause set (D6).** The orchestrator writes one tick summary per orbit
run to the hash-chained evidence log (`tool: "orbital.tick"`, `actor: "orbital-orchestrator"`,
`decision: "log"`, no `compliance_mapping`: ticks are operational telemetry and never appear in a
compliance export; amended after review, the original draft mapped them to SOC 2). `args` is validated by a strict schema whose strings are enums, fixed regexes or
members of the closed failure-cause set in `@orbital/core`, so no cluster text can enter. Entries
are appended only when `RunConfig.recordTickSummary` is true (set in `main.ts`). Kubernetes API
failures (RBAC denied, unauthorized, unreachable) are classified separately from model failures.
Cost: four extra evidence entries per interval (96 per day at the 1 h default); retention is
unchanged. Rejected: an in-memory `/internal/status` on the orchestrator, which resets on every
restart (a false "waiting") and is neither durable nor auditable.

**Health ratio rule and honest staleness (D7).** For each orbit take its most recent tick summary.
With A the attempted kinds summed over those ticks and F those that did not complete,
`failing := (A > 0 && 2*F >= A) || some orbit has A_o > 0 && F_o == A_o` and
`degraded := F > 0 && !failing`. One later success no longer hides failures. An orbit is stale iff
`now - lastTick.finishedAt > scheduleIntervalMs + kinds * DEFAULT_INVESTIGATION_TIMEOUT_MS +
3 * ORBIT_STAGGER_MS + 120_000`. Logs without ticks fall back to the previous rules.

**Kubernetes reachability probe (D8).** Before its investigations every run calls `GET /version`
with a 5 s timeout, a non-resource read every authenticated identity may make. An unreachable or
unauthorized result fast-fails each kind with a fixed Kubernetes cause instead of waiting out the
120 s investigation timeout.

**Chart RBAC enumeration uses `yq` (D9).** `scripts/check-chart-rbac.sh` enumerates the rendered
ClusterRole and Role rules with mikefarah `yq` v4, a local and CI tool (preinstalled on GitHub
`ubuntu-24.04` runners), not a runtime dependency. Rejected: a `js-yaml` devDependency plus a
vitest spec (a new dependency for one check) and awk parsing of `helm template` output (fragile
with flow and block YAML).

**Chart version 0.3.0 (D10).** `charts/orbital/Chart.yaml` `version` and `appVersion` move from
`0.2.0` to `0.3.0`, a pre-1.0 minor bump for a breaking default change. The lockstep check stays
green.

## Consequences

- A default install has no write-capable workload, no `delete` verb and no apply surface; verdicts
  still list proposed manifests as text.
- Anyone relying on Apply must set `remediation.enabled=true`.
- The evidence log gains tick entries. They carry no `compliance_mapping`, so `exportEvidence` for a control never includes them; only verdicts and approvals are exported as evidence.
- `yq` becomes a required tool for the RBAC check.

## Alternatives rejected

- Toggle inferred from `ORBITAL_REMEDIATION_BASE_URL` (D2).
- Dynamic Nest module for disabled endpoints (D3).
- In-memory orchestrator status endpoint (D6).
- `js-yaml` devDependency or awk for RBAC enumeration (D9).
