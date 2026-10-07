import type { CoreV1Api } from '@kubernetes/client-node';
import { redactSecrets, type ToolHandler } from '@orbital/core';

const MAX_TAIL_LINES = 500;
const DEFAULT_TAIL_LINES = 200;
// 500 lines can still be 500 huge lines; cap the bytes the API returns so redaction input stays bounded.
const MAX_LOG_BYTES = 1_048_576;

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
      'Read the tail of a single container\'s logs (clamped to at most 500 lines and 1 MiB; read-only; ' +
      'RBAC verb: get on pods/log). Secret-looking values are replaced with [REDACTED:<kind>].',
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
          limitBytes: MAX_LOG_BYTES,
        });
        // Pod logs are attacker-influenced and routinely carry credentials; redact once here so the
        // triage prompt, the input-gate fingerprint, model-authored verdict text and the evidence
        // log never see raw secret values. Shape stays { logs } for every consumer.
        return JSON.stringify({ logs: redactSecrets(typeof logs === 'string' ? logs : '') });
      } catch (err) {
        return toolError('read_pod_logs', err);
      }
    },
  };
}
