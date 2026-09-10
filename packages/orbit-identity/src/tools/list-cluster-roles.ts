import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListClusterRolesTool(rbac: RbacAuthorizationV1Api): ToolHandler {
  return {
    name: 'list_cluster_roles',
    description:
      'List cluster-scoped ClusterRoles, including their PolicyRules (verbs/resources/' +
      'apiGroups) (read-only; RBAC verb: list).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    async execute(): Promise<string> {
      try {
        const list = await rbac.listClusterRole({});
        const clusterRoles = (list.items ?? []).map((item) => ({
          name: item.metadata?.name,
          labels: item.metadata?.labels ?? {},
          rules: (item.rules ?? []).map((r) => ({
            apiGroups: r.apiGroups ?? [],
            resources: r.resources ?? [],
            verbs: r.verbs,
          })),
        }));
        return JSON.stringify({ clusterRoles });
      } catch (err) {
        return toolError('list_cluster_roles', err);
      }
    },
  };
}
