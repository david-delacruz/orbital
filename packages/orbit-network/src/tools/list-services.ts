import type { CoreV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListServicesInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListServicesTool(core: CoreV1Api): ToolHandler {
  return {
    name: 'list_services',
    description:
      'List Services in a namespace, including type and port mappings (read-only; RBAC ' +
      'verb: list).',
    inputSchema: {
      type: 'object',
      properties: { namespace: { type: 'string' } },
      required: ['namespace'],
    },
    async execute(input: unknown): Promise<string> {
      const { namespace } = input as ListServicesInput;
      try {
        const list = await core.listNamespacedService({ namespace });
        const services = (list.items ?? []).map((item) => ({
          name: item.metadata?.name,
          namespace: item.metadata?.namespace,
          labels: item.metadata?.labels ?? {},
          type: item.spec?.type,
          ports: (item.spec?.ports ?? []).map((p) => ({
            port: p.port,
            targetPort: p.targetPort,
            protocol: p.protocol,
          })),
        }));
        return JSON.stringify({ services });
      } catch (err) {
        return toolError('list_services', err);
      }
    },
  };
}
