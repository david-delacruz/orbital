import type { CoreV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListPodsInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  // Operator-visibility logging (Fix 1, REM-FIX): without this, a K8s API failure is only
  // ever visible as a same-shaped JSON string handed to the model — invisible to anyone
  // running the real system.
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createListPodsTool(core: CoreV1Api): ToolHandler {
  return {
    name: 'list_pods',
    description:
      'List pods in a namespace, including container image references and security ' +
      'context (read-only; RBAC verb: list).',
    inputSchema: {
      type: 'object',
      properties: { namespace: { type: 'string' } },
      required: ['namespace'],
    },
    async execute(input: unknown): Promise<string> {
      const { namespace } = input as ListPodsInput;
      try {
        const list = await core.listNamespacedPod({ namespace });
        const pods = (list.items ?? []).map((pod) => ({
          name: pod.metadata?.name,
          namespace: pod.metadata?.namespace,
          phase: pod.status?.phase,
          nodeName: pod.spec?.nodeName,
          labels: pod.metadata?.labels ?? {},
          annotations: pod.metadata?.annotations ?? {},
          serviceAccountName: pod.spec?.serviceAccountName,
          podSecurityContext: pod.spec?.securityContext ?? {},
          containers: (pod.spec?.containers ?? []).map((c) => ({
            name: c.name,
            image: c.image,
            securityContext: c.securityContext ?? {},
          })),
          containerStatuses: (pod.status?.containerStatuses ?? []).map((cs) => ({
            name: cs.name,
            ready: cs.ready,
            restartCount: cs.restartCount,
            image: cs.image,
            state: cs.state,
          })),
        }));
        return JSON.stringify({ pods });
      } catch (err) {
        return toolError('list_pods', err);
      }
    },
  };
}
