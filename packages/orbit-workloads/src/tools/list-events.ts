import type { CoreV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListEventsInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  return JSON.stringify({
    error: 'k8s-api-error',
    tool,
    message: err instanceof Error ? err.message : String(err),
  });
}

export function createListEventsTool(core: CoreV1Api): ToolHandler {
  return {
    name: 'list_events',
    description:
      'List the most recent 100 events in a namespace, sorted descending by lastTimestamp ' +
      '(read-only; RBAC verb: list).',
    inputSchema: {
      type: 'object',
      properties: { namespace: { type: 'string' } },
      required: ['namespace'],
    },
    async execute(input: unknown): Promise<string> {
      const { namespace } = input as ListEventsInput;
      try {
        const list = await core.listNamespacedEvent({ namespace });
        const events = (list.items ?? [])
          .map((e) => ({
            reason: e.reason,
            message: e.message,
            type: e.type,
            firstTimestamp: e.firstTimestamp,
            lastTimestamp: e.lastTimestamp,
            count: e.count,
            involvedObject: { kind: e.involvedObject?.kind, name: e.involvedObject?.name },
          }))
          .sort((a, b) => {
            const aTime = a.lastTimestamp ? new Date(a.lastTimestamp as unknown as string).getTime() : 0;
            const bTime = b.lastTimestamp ? new Date(b.lastTimestamp as unknown as string).getTime() : 0;
            return bTime - aTime;
          })
          .slice(0, 100);
        return JSON.stringify({ events });
      } catch (err) {
        return toolError('list_events', err);
      }
    },
  };
}
