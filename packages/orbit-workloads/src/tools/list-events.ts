import type { CoreV1Api } from '@kubernetes/client-node';
import type { ToolHandler } from '@orbital/core';

interface ListEventsInput {
  namespace: string;
}

function toolError(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${tool}] K8s API call failed: ${message}`);
  return JSON.stringify({ error: 'k8s-api-error', tool, message });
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
            eventTime: e.eventTime,
            count: e.count,
            involvedObject: { kind: e.involvedObject?.kind, name: e.involvedObject?.name },
          }))
          .sort((a, b) => {
            // Real single-occurrence K8s events often only populate the newer `eventTime`
            // field, not the legacy/aggregated `lastTimestamp` — falling straight to epoch-0
            // for those would wrongly sort them to the bottom and risk dropping them via the
            // slice(0,100) cap below.
            const aRef = a.lastTimestamp ?? a.eventTime;
            const bRef = b.lastTimestamp ?? b.eventTime;
            const aTime = aRef ? new Date(aRef as unknown as string).getTime() : 0;
            const bTime = bRef ? new Date(bRef as unknown as string).getTime() : 0;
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
