# 0011 — Watch scope and namespace RBAC

Status: accepted, 2026-10-08. (The plan that introduced this ADR calls it 0010; 0010 was taken by
`0010-remediation-opt-in-and-first-run-status.md`, so this is the next free number. Every "ADR 0010"
reference in the watch-scope plan means this file.)

## Context

Orbital watched exactly one namespace: `namespace.watch`, defaulting to the release namespace. On a
real cluster that default is nearly useless, because the workloads worth watching are in other
namespaces. Moving to several namespaces touches RBAC (what the read-only `orbit-workloads`
ServiceAccount may list), cost (N namespaces means N times the model calls), the data model
(verdict namespace, input-gate keys) and the first-run status system added by ADR 0010 (tick
summaries and health, which assumed one namespace).

## Decision

**D1 Default scope is `all`.** With no scope values, Orbital watches every namespace except
`kube-system`, `kube-public`, `kube-node-lease` and the release namespace. `watch.includeSystemNamespaces`
and `watch.includeReleaseNamespace` (both default `false`) and `watch.exclude: []` adjust that list.

**D2 Four render-time scope shapes**, resolved by helper `orbital.watchMode`:
1. `legacy`: `namespace.watch` is non-empty. Renders byte-identically to the previous chart (one Role
   and RoleBinding `orbit-workloads` in that namespace, env `ORBITAL_WATCH_NAMESPACE`). The live OVH
   install (`watch: apps`) is unchanged. Combining it with any `watch.*` value fails the render.
2. `list`: `watch.namespaces: [a, b]`. One namespaced Role and RoleBinding per namespace. No
   cluster-wide read. This is the minimal-privilege mode.
3. `selector`: `watch.namespaceSelector: {k: v}`. Same ClusterRole as `all`; the namespace filter is
   applied by the application and is **not** an RBAC boundary.
4. `all` (default): ClusterRole `<release>-orbit-workloads-scope` plus ClusterRoleBinding, get/list/watch
   on exactly the kinds the Role grants, plus `namespaces` get/list/watch.
`watch.mode` is `""` (auto) or explicitly `all`, `list` or `selector`; an explicit mode with
inconsistent inputs fails the render.

**D3 No silent privilege widening on upgrade.** On `helm upgrade`, if the scope resolves to `all` only
because nothing was configured, and the live release still has the old namespaced Role `orbit-workloads`
in the release namespace but no `<release>-orbit-workloads-scope` ClusterRoleBinding, the render fails.
The message names both ways out: `--set namespace.watch=<ns>` or `--set watch.mode=all`. The guard uses
`lookup`, so offline renders are unaffected.

**D4 Remediation write RBAC is never widened.** Remediation is opt-in (ADR 0010), so the default render
has no remediation RBAC at all. When `remediation.enabled=true`: in `legacy` mode the
`orbital-remediation` Role is unchanged; in `list` mode its namespaced Role (get/delete rolebindings) is
rendered per listed namespace, the same "watched namespace" meaning as before; in `all` and `selector`
modes **no** namespaced remediation Role is rendered, so deleting a namespaced RoleBinding fails closed
with 403 through the existing `{ok:false,error}` path. The remediation ClusterRole
(clusterrolebindings get/delete) is unchanged.

**D5 Data model: no schema change.** The canonical namespace of a verdict is the existing
`affectedAsset.namespace`. There is no new top-level verdict field, so the hash chain, `verifyChain`,
existing verdicts and the evidence-log format are untouched. Writers stamp
`affectedAsset.namespace = ctx.namespace` (the namespace the code investigated) instead of the model's
claim. The fingerprint and the dedup key already include the namespace.

**D6 Fan-out is one orbit run iterating namespaces.** One `BudgetGate` per orbit per tick now covers
every namespace that orbit visits, so per-orbit per-tick spend stays bounded by the per-run cap
whatever N is. Namespaces are visited in least-recently-visited order (rotation persisted to
`/data/scope-rotation.json`). A run stops starting new namespaces once
`orchestrator.maxNamespacesPerRun` (default `10`, `0` = unlimited) namespaces each made at least one
model call. Namespaces whose input is unchanged cost nothing and do not count. Unvisited namespaces
are "deferred" and come first next tick.

**D7 Daily-cap protection in multi-namespace modes.** When the scope is not `legacy` and
`maxUsdPerDay > 0`, the effective per-run cap is
`min(maxUsdPerRun, maxUsdPerDay / (dailyCapMinTicks x orbitCount))` with `dailyCapMinTicks` default `4`
and `orbitCount` 4. Legacy keeps today's semantics exactly.

**D8 Input-gate keys.** Legacy mode keeps bare `kind` keys, so `/data/input-gate.json` is unchanged.
Other modes wrap the gate so keys become `<namespace>/<kind>`.

**D9 Tick summaries represent N namespaces as one aggregated tick per orbit run.** The first-run status
system (ADR 0010 D6, D7) reads the most recent tick per orbit, so splitting a run into one entry per
namespace would make "the latest tick" mean "the last namespace visited" and hide failures elsewhere.
Instead the run still writes exactly one `orbital.tick` per orbit (4 per interval, same evidence cost):
`attempted`, `completed`, `findings`, `kinds` (kinds times visited namespaces, so the staleness
threshold scales with the work done) and `resourcesRead` are summed over the visited namespaces;
`resourcesRead` takes the largest list within one namespace and sums across the visited namespaces; `failed` lists distinct `{kind, reason, cause}` triples and a new optional `failedCount` carries the
exact number of failed kind-runs (health reads `failedCount ?? failed.length`, so a legacy entry means
what it always meant). `namespace` becomes optional: present on legacy single-namespace ticks, absent on
aggregated ticks, which instead carry an optional strict `scope: {mode, total, visited, billed,
deferred}` of small integers and an enum. The schema stays `.strict()`, every string stays an enum, a
fixed regex or a closed-cause member (no free text), the entry shape is unchanged for the hash chain,
and legacy ticks and old log entries keep parsing. Deferred namespaces are reported in `scope.deferred`
and are not failures.

**D10 Secrets stay excluded.** No rendered rule for `orbit-workloads` in any mode names `secrets`,
`configmaps` or `*`, and no verb outside get/list/watch. Tools are unchanged; `read_pod_logs` keeps
`redactSecrets()`.

## Rejected alternatives

- **Cluster-wide list calls (`listPodForAllNamespaces`) in one investigation per kind.** Fewer API
  calls, but one huge triage prompt (context-gate halts, cost spikes), cross-namespace attribution by
  the model, and every tool and prompt would change.
- **Per-namespace Roles rendered from a render-time `lookup` of namespaces for "all".** Namespaces
  created after install are never covered, and offline renders cannot work.
- **Default stays the release namespace.** Nearly useless on a real cluster; zero-config is the goal.
- **A remediation ClusterRole with `delete` on rolebindings in `all` mode.** That widens write RBAC as a
  side effect of a read-scope change.
- **One tick per namespace.** Breaks "latest tick per orbit" health semantics and multiplies evidence
  entries by N.
- **A new top-level verdict `namespace` field.** Needless schema change; `affectedAsset.namespace`
  already exists.

## Consequences

- `all` and `selector` grant cluster-wide read of pods, `pods/log`, events, services, deployments,
  roles, rolebindings and networkpolicies, including `kube-system`. Exclusion is application-level only
  and log redaction is best-effort. `list` mode is the documented least-privilege alternative.
- A run is bounded by time as well as by billed namespaces: `orchestrator.maxRunSeconds` (default 80% of the
  schedule interval, at least 60 s) stops new namespaces from starting and defers the rest in rotation order, and an
  orbit never starts a run while its previous one is still going. The rotation file is written once per run and
  pruned to the live scope. The stale threshold counts at most 10 namespaces' worth of kinds.
- `watch.exclude` and the `include*` switches are rejected in `list` mode (they would be silently ignored).
- Cluster-scoped RBAC objects are re-read once per namespace per orbit per tick (API load only; model
  cost is still gated).
- In `all` and `selector` modes with remediation on, deleting a namespaced RoleBinding through
  remediation is unavailable (403, fail closed).
- Releases on the old implicit default must choose explicitly on `helm upgrade` (D3).
- The D3 guard looks up this release's `orbit-workloads` Role in every namespace, so it also fires for a
  legacy `namespace.watch` other than the release namespace (the OVH shape). It runs only on a real
  `helm upgrade` or `--dry-run=server`: `helm template`, `--dry-run=client` and Argo CD/GitOps see no live
  objects and never trigger it, so GitOps users must set `namespace.watch` or `watch.mode` explicitly.
- With `--reuse-values`, `--set namespace.watch=null` does not clear a stored value; use
  `--set-string namespace.watch=`.
- kind's `local-path-storage` namespace is watched under the default; add it to `watch.exclude`.
- `orbital.tick` entries gain optional fields; older readers that ignore unknown fields are not
  supported (the schema is strict), so server and orchestrator must be upgraded together (they ship in
  one image).
