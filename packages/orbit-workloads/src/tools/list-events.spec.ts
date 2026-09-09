import { describe, test, expect, vi } from 'vitest';
import type { CoreV1Api, CoreV1Event, CoreV1EventList } from '@kubernetes/client-node';
import { createListEventsTool } from './list-events.js';

function fakeCore(eventList: CoreV1EventList): CoreV1Api {
  return { listNamespacedEvent: vi.fn().mockResolvedValue(eventList) } as unknown as CoreV1Api;
}

function makeEvent(overrides: Partial<CoreV1Event>): CoreV1Event {
  return {
    reason: 'Started',
    message: 'Started container',
    type: 'Normal',
    firstTimestamp: '2026-09-09T10:00:00Z',
    lastTimestamp: '2026-09-09T10:00:00Z',
    count: 1,
    involvedObject: { kind: 'Pod', name: 'checkout-7d9' },
    ...overrides,
  } as unknown as CoreV1Event;
}

describe('list_events tool', () => {
  test('returns a JSON summary sorted descending by lastTimestamp, capped to 100', async () => {
    const events = Array.from({ length: 105 }, (_, i) =>
      makeEvent({
        reason: `Event${i}`,
        lastTimestamp: new Date(2026, 0, 1, 0, i).toISOString() as unknown as CoreV1Event['lastTimestamp'],
      }),
    );
    const tool = createListEventsTool(fakeCore({ items: events } as unknown as CoreV1EventList));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.events).toHaveLength(100);
    expect(parsed.events[0].reason).toBe('Event104');
    expect(parsed.events[0]).toMatchObject({
      reason: 'Event104',
      type: 'Normal',
      involvedObject: { kind: 'Pod', name: 'checkout-7d9' },
    });
  });

  test('sorts an event with only eventTime set (no lastTimestamp) by its eventTime, instead of dropping it to the bottom as epoch-0', async () => {
    const eventTimeOnly = makeEvent({
      reason: 'SingleOccurrence',
      lastTimestamp: undefined,
      eventTime: '2026-09-09T09:59:00Z' as unknown as CoreV1Event['eventTime'],
    });
    const olderLastTimestamp = makeEvent({
      reason: 'OlderAggregated',
      lastTimestamp: '2026-09-09T09:00:00Z' as unknown as CoreV1Event['lastTimestamp'],
    });
    const tool = createListEventsTool(
      fakeCore({ items: [olderLastTimestamp, eventTimeOnly] } as unknown as CoreV1EventList),
    );
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    // eventTimeOnly (09:59) is more recent than olderLastTimestamp (09:00), so it must sort
    // first — not fall to epoch-0 and land last, and not be dropped by the 100-item cap.
    expect(parsed.events[0].reason).toBe('SingleOccurrence');
    expect(parsed.events).toHaveLength(2);
  });

  test('calls the underlying API with exactly the requested namespace', async () => {
    const core = fakeCore({ items: [makeEvent({})] } as unknown as CoreV1EventList);
    const tool = createListEventsTool(core);
    await tool.execute({ namespace: 'orbital-evals' });
    expect(core.listNamespacedEvent).toHaveBeenCalledWith({ namespace: 'orbital-evals' });
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const core = {
      listNamespacedEvent: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
    } as unknown as CoreV1Api;
    const tool = createListEventsTool(core);
    const result = await tool.execute({ namespace: 'x' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_events' });
    expect(parsed.message).toContain('forbidden');
  });

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const core = {
        listNamespacedEvent: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
      } as unknown as CoreV1Api;
      const tool = createListEventsTool(core);
      await tool.execute({ namespace: 'x' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('list_events');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('forbidden');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createListEventsTool(fakeCore({ items: [] } as unknown as CoreV1EventList));
    expect(tool.name).toBe('list_events');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['namespace'],
    });
  });
});
