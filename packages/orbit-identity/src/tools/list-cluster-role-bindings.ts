import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListClusterRoleBindingsTool(rbac: RbacAuthorizationV1Api): ToolHandler {
  return {
    name: 'list_cluster_role_bindings',
    description:
      'List cluster-scoped ClusterRoleBindings, including roleRef and subjects (read-only; ' +
      'RBAC verb: list).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    async execute(): Promise<string> {
      try {
        const list = await rbac.listClusterRoleBinding({});
        const clusterRoleBindings = (list.items ?? []).map((crb) => ({
          name: crb.metadata?.name,
          labels: crb.metadata?.labels ?? {},
          roleRef: { kind: crb.roleRef.kind, name: crb.roleRef.name },
          subjects: (crb.subjects ?? []).map((s) => ({
            kind: s.kind,
            name: s.name,
            namespace: s.namespace,
          })),
        }));
        return JSON.stringify({ clusterRoleBindings });
      } catch (err) {
        return toolError('list_cluster_role_bindings', err);
      }
    },
  };
}
