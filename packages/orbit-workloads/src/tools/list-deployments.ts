import type { AppsV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListDeploymentsInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListDeploymentsTool(apps: AppsV1Api): ToolHandler {
  return {
    name: 'list_deployments',
    description:
      'List deployments in a namespace, including container image references and the ' +
      'orbital.dev/previous-image annotation when present (read-only; RBAC verb: list).',
    inputSchema: {
      type: 'object',
      properties: { namespace: { type: 'string' } },
      required: ['namespace'],
    },
    async execute(input: unknown): Promise<string> {
      const { namespace } = input as ListDeploymentsInput;
      try {
        const list = await apps.listNamespacedDeployment({ namespace });
        const deployments = (list.items ?? []).map((d) => ({
          name: d.metadata?.name,
          namespace: d.metadata?.namespace,
          replicas: d.spec?.replicas,
          readyReplicas: d.status?.readyReplicas,
          annotations: d.metadata?.annotations ?? {},
          previousImageAnnotation: d.metadata?.annotations?.['orbital.dev/previous-image'],
          containers: (d.spec?.template?.spec?.containers ?? []).map((c) => ({
            name: c.name,
            image: c.image,
          })),
        }));
        return JSON.stringify({ deployments });
      } catch (err) {
        return toolError('list_deployments', err);
      }
    },
  };
}
