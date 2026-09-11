import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListRoleBindingsInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListRoleBindingsTool(rbac: RbacAuthorizationV1Api): ToolHandler {
  return {
    name: 'list_role_bindings',
    description:
      'List namespaced RoleBindings, including roleRef and subjects (read-only; RBAC verb: ' +
      'list).',
    inputSchema: {
      type: 'object',
      properties: { namespace: { type: 'string' } },
      required: ['namespace'],
    },
    async execute(input: unknown): Promise<string> {
      const { namespace } = input as ListRoleBindingsInput;
      try {
        const list = await rbac.listNamespacedRoleBinding({ namespace });
        const roleBindings = (list.items ?? []).map((rb) => ({
          name: rb.metadata?.name,
          namespace: rb.metadata?.namespace,
          labels: rb.metadata?.labels ?? {},
          roleRef: { kind: rb.roleRef.kind, name: rb.roleRef.name },
          subjects: (rb.subjects ?? []).map((s) => ({
            kind: s.kind,
            name: s.name,
            namespace: s.namespace,
          })),
        }));
        return JSON.stringify({ roleBindings });
      } catch (err) {
        return toolError('list_role_bindings', err);
      }
    },
  };
}
