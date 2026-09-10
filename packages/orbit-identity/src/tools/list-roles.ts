import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListRolesInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListRolesTool(rbac: RbacAuthorizationV1Api): ToolHandler {
  return {
    name: 'list_roles',
    description:
      'List namespaced Roles, including their PolicyRules (verbs/resources/apiGroups) ' +
      '(read-only; RBAC verb: list).',
    inputSchema: {
      type: 'object',
      properties: { namespace: { type: 'string' } },
      required: ['namespace'],
    },
    async execute(input: unknown): Promise<string> {
      const { namespace } = input as ListRolesInput;
      try {
        const list = await rbac.listNamespacedRole({ namespace });
        const roles = (list.items ?? []).map((item) => ({
          name: item.metadata?.name,
          namespace: item.metadata?.namespace,
          labels: item.metadata?.labels ?? {},
          rules: (item.rules ?? []).map((r) => ({
            apiGroups: r.apiGroups ?? [],
            resources: r.resources ?? [],
            verbs: r.verbs,
          })),
        }));
        return JSON.stringify({ roles });
      } catch (err) {
        return toolError('list_roles', err);
      }
    },
  };
}
