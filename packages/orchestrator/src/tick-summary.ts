import { TickSummarySchema, type ResourceKey, type TickSummary, type ToolRegistry } from '@orbital/core';

/** Counts only: names and values of cluster objects are never retained (ADR 0010 D6). */
export type ResourceTally = Partial<Record<ResourceKey, number>>;

/** The nine list tools, the resource each reports, and the key its JSON output carries the list in. */
const TOOL_RESOURCE: Record<string, { key: ResourceKey; field: string }> = {
  list_pods: { key: 'pods', field: 'pods' },
  list_deployments: { key: 'deployments', field: 'deployments' },
  list_events: { key: 'events', field: 'events' },
  list_role_bindings: { key: 'rolebindings', field: 'roleBindings' },
  list_cluster_role_bindings: { key: 'clusterrolebindings', field: 'clusterRoleBindings' },
  list_roles: { key: 'roles', field: 'roles' },
  list_cluster_roles: { key: 'clusterroles', field: 'clusterRoles' },
  list_network_policies: { key: 'networkpolicies', field: 'networkPolicies' },
  list_services: { key: 'services', field: 'services' },
};

/** Keeps the largest list length seen per resource. Anything unparseable or unknown is ignored. */
export function tallyToolOutput(tally: ResourceTally, tool: string, output: string): void {
  const spec = Object.prototype.hasOwnProperty.call(TOOL_RESOURCE, tool) ? TOOL_RESOURCE[tool] : undefined;
  if (!spec) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return; // not JSON (an error string): nothing to count
  }
  if (typeof parsed !== 'object' || parsed === null) return;
  const list = (parsed as Record<string, unknown>)[spec.field];
  if (!Array.isArray(list)) return;
  tally[spec.key] = Math.max(tally[spec.key] ?? 0, list.length);
}

/** Wraps a registry so each dispatch is tallied. Only `dispatch` is overridden: it forwards the
 *  same arguments once and returns exactly the inner output, so tools and trust gates are untouched. */
export function countingRegistry(registry: ToolRegistry, tally: ResourceTally): ToolRegistry {
  return Object.create(registry, {
    dispatch: {
      value: async (name: string, input: unknown): Promise<string> => {
        const out = await registry.dispatch(name, input);
        tallyToolOutput(tally, name, out);
        return out;
      },
    },
  }) as ToolRegistry;
}

export interface BuildTickSummaryInput {
  orbit: TickSummary['orbit'];
  startedAt: string;
  finishedAt: string;
  /** The single watched namespace (legacy). Omitted for an aggregated multi-namespace run. */
  namespace?: string;
  /** Kind-runs in this tick: the orbit's kinds, times the namespaces entered in a multi-namespace run. */
  kinds: number;
  /** Kinds not attempted because the daily spend cap was already reached (announcement included). */
  capSkipped: number;
  findings: number;
  failed: TickSummary['failed'];
  kubeApi: TickSummary['kubeApi'];
  dailyCapReached: boolean;
  tally: ResourceTally;
  /** Aggregated multi-namespace run (ADR 0011 D9): `failed` holds one entry per failed kind-run
   *  and is collapsed to distinct triples here, with the exact count kept in `failedCount`. */
  scope?: NonNullable<TickSummary['scope']>;
}

/** Distinct (kind, reason, cause) triples, in first-seen order, bounded by the schema's list limit. */
function distinctFailures(failed: TickSummary['failed']): TickSummary['failed'] {
  const seen = new Set<string>();
  const out: TickSummary['failed'] = [];
  for (const f of failed) {
    const key = `${f.kind}|${f.reason}|${f.cause ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out.slice(0, MAX_DISTINCT_FAILURES);
}

const MAX_DISTINCT_FAILURES = 64;

/** Throws (ZodError) if anything is outside the fixed vocabulary; the caller treats that as a failed append. */
export function buildTickSummary(i: BuildTickSummaryInput): TickSummary {
  const attempted = i.kinds - i.capSkipped;
  return TickSummarySchema.parse({
    orbit: i.orbit,
    startedAt: i.startedAt,
    finishedAt: i.finishedAt,
    ...(i.namespace !== undefined ? { namespace: i.namespace } : {}),
    kinds: i.kinds,
    attempted,
    completed: attempted - i.failed.length,
    findings: i.findings,
    failed: i.scope ? distinctFailures(i.failed) : i.failed,
    ...(i.scope ? { failedCount: i.failed.length, scope: i.scope } : {}),
    kubeApi: i.kubeApi,
    dailyCapReached: i.dailyCapReached,
    resourcesRead: { ...i.tally },
  });
}
