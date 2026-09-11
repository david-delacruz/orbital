import type { NetworkingV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListNetworkPoliciesInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListNetworkPoliciesTool(networking: NetworkingV1Api): ToolHandler {
  return {
    name: 'list_network_policies',
    description:
      'List NetworkPolicies in a namespace, including pod selector, policy types and ' +
      'egress rules (read-only; RBAC verb: list).',
    inputSchema: {
      type: 'object',
      properties: { namespace: { type: 'string' } },
      required: ['namespace'],
    },
    async execute(input: unknown): Promise<string> {
      const { namespace } = input as ListNetworkPoliciesInput;
      try {
        const list = await networking.listNamespacedNetworkPolicy({ namespace });
        const networkPolicies = (list.items ?? []).map((item) => ({
          name: item.metadata?.name,
          namespace: item.metadata?.namespace,
          labels: item.metadata?.labels ?? {},
          policyTypes: item.spec?.policyTypes ?? [],
          podSelector: item.spec?.podSelector ?? {},
          egress: (item.spec?.egress ?? []).map((rule) => ({
            to: rule.to ?? [],
            ports: rule.ports ?? [],
          })),
        }));
        return JSON.stringify({ networkPolicies });
      } catch (err) {
        return toolError('list_network_policies', err);
      }
    },
  };
}
