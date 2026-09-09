import type { CoreV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

const MAX_TAIL_LINES = 500;
const DEFAULT_TAIL_LINES = 200;

interface ReadPodLogsInput {
  name: string;
  namespace: string;
  container: string;
  tailLines?: number;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
}

export function createReadPodLogsTool(core: CoreV1Api): ToolHandler {
  return {
    name: 'read_pod_logs',
    description:
      'Read the tail of a single container\'s logs (clamped to at most 500 lines; read-only; ' +
      'RBAC verb: get on pods/log).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        namespace: { type: 'string' },
        container: { type: 'string' },
        tailLines: { type: 'number' },
      },
      required: ['name', 'namespace', 'container'],
    },
    async execute(input: unknown): Promise<string> {
      const { name, namespace, container, tailLines } = input as ReadPodLogsInput;
      const requestedTailLines =
        typeof tailLines === 'number' && Number.isFinite(tailLines) && tailLines >= 0
          ? tailLines
          : DEFAULT_TAIL_LINES;
      const clampedTailLines = Math.max(0, Math.min(requestedTailLines, MAX_TAIL_LINES));
      try {
        const logs = await core.readNamespacedPodLog({
          name,
          namespace,
          container,
          tailLines: clampedTailLines,
          timestamps: true,
        });
        return JSON.stringify({ logs });
      } catch (err) {
        return toolError('read_pod_logs', err);
      }
    },
  };
}
