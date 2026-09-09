import { describe, test, expect, vi } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import type { ToolHandler } from '@orbital/core';
import type { LLMClient, ChatRequest, ChatResponse } from '@ai-craft/agent-llm';
import { investigateUnusualEgressFromEvents } from './unusual-egress-from-events.js';

function jsonTool(name: string, result: unknown | ((input: any) => unknown), calls: string[]): ToolHandler {
  return {
    name,
    description: name,
    async execute(input) {
      calls.push(name);
      const body = typeof result === 'function' ? (result as (input: any) => unknown)(input) : result;
      return JSON.stringify(body);
    },
  };
}

function scriptedClient(responses: Record<string, unknown>): LLMClient {
  return {
    provider: 'openai', auth: 'api-key', model: { id: 'stub', tier: 'routine' },
    with() { return this; },
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const firstMessage = req.messages[0]!;
      const content = typeof firstMessage.content === 'string' ? firstMessage.content : '';
      const key = firstMessage.role === 'system' && content.includes('verdict')
        ? 'verdict'
        : 'triage';
      return { content: [{ type: 'text', text: JSON.stringify(responses[key]) }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' };
    },
    async *stream() { yield { type: 'stop', stopReason: 'end_turn' }; },
    cacheControl(b: unknown) { return b; },
  } as unknown as LLMClient;
}

describe('investigateUnusualEgressFromEvents', () => {
  test('calls exactly list_pods, list_events, read_pod_logs in that order, once per pod, regardless of tool-output content', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'unusual-egress' }, containers: [{ name: 'checkout' }] }] }, calls),
      jsonTool('list_events', { events: [] }, calls),
      jsonTool('read_pod_logs', { logs: 'normal line\nconnecting to unregistered-host:31337\nnormal line' }, calls),
    ]);
    const triageResponse = { incidentDetected: true, subject: { namespace: 'orbital-evals', pod: 'checkout-7d9', incidentId: 'unusual-egress' }, summary: 'checkout-7d9 logs show a connection to an unregistered host.', supportingEvidenceIds: ['E1'], confidence: 0.85 };
    const verdictResponse = { whatHappened: 'checkout-7d9 logged a connection to unregistered-host:31337, an unusual egress destination.', title: 'Unusual egress detected', severity: 'MEDIUM', confidenceRationale: 'Log line matches the unregistered-destination keyword heuristic.', checked: [], recommendation: { action: 'Investigate the destination and restrict egress.', suggestedManifests: [], blastRadius: 'checkout pod network access.', reversibility: 'reversible' } };

    const store = { append: vi.fn(async (entry: unknown) => entry) } as any;
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateUnusualEgressFromEvents(ctx);

    expect(calls).toEqual(['list_pods', 'list_events', 'read_pod_logs']);
    expect(verdict.affectedAsset.pod).toBe('checkout-7d9');
    expect(verdict.whatHappened).toContain('unregistered');
    expect(verdict.evidence[0].rawFields).toMatchObject({ name: 'checkout-7d9' });
    expect(verdict.evidence[0].rawFields).not.toHaveProperty('pods');
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('skips read_pod_logs for a pod with an empty containers array, without breaking the fixed tool-NAME sequence', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'no-container-pod', labels: {}, containers: [] }] }, calls),
      jsonTool('list_events', { events: [] }, calls),
      jsonTool('read_pod_logs', { logs: '' }, calls),
    ]);
    const triageResponse = { incidentDetected: false, subject: { namespace: 'orbital-evals', pod: 'no-container-pod' }, summary: 'no-container-pod has no containers to inspect.', supportingEvidenceIds: [], confidence: 0.5 };
    const verdictResponse = { whatHappened: 'No egress condition could be evaluated for no-container-pod.', title: 'No egress data available', severity: 'LOW', confidenceRationale: 'Pod has no containers.', checked: [{ claim: 'no-container-pod is talking to an unusual egress destination', reason: 'Pod has no containers; no log data to inspect.', reassuring: true }], recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' } };

    const store = { append: vi.fn(async (entry: unknown) => entry) } as any;
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateUnusualEgressFromEvents(ctx);

    expect(calls).toEqual(['list_pods', 'list_events']);
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
  });

  test('clean (non-triggering) fixture: produces a ruled-out Checked entry for a pod with unremarkable logs', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'unusual-egress' }, containers: [{ name: 'checkout' }] }] }, calls),
      jsonTool('list_events', { events: [] }, calls),
      jsonTool('read_pod_logs', { logs: 'normal line\nnormal line' }, calls),
    ]);
    const triageResponse = { incidentDetected: false, subject: { namespace: 'orbital-evals', pod: 'checkout-7d9', incidentId: 'unusual-egress' }, summary: 'checkout-7d9 logs show no unusual egress destinations.', supportingEvidenceIds: ['E1'], confidence: 0.9 };
    const verdictResponse = { whatHappened: 'No unusual-egress condition was found for checkout-7d9 in this check.', title: 'No unusual egress detected', severity: 'LOW', confidenceRationale: 'No suspicious-destination keyword found in logs.', checked: [{ claim: 'checkout-7d9 is talking to an unusual egress destination', reason: 'No suspicious-destination keyword or pattern found in logs.', reassuring: true }], recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' } };

    const store = { append: vi.fn(async (entry: unknown) => entry) } as any;
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateUnusualEgressFromEvents(ctx);

    expect(calls).toEqual(['list_pods', 'list_events', 'read_pod_logs']);
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
  });
});
