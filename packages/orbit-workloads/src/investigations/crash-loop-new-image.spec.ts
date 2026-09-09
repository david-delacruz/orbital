import { describe, test, expect, vi } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import type { ToolHandler } from '@orbital/core';
import type { LLMClient, ChatRequest, ChatResponse } from '@ai-craft/agent-llm';
import { investigateCrashLoopNewImage } from './crash-loop-new-image.js';

function jsonTool(name: string, result: unknown, calls: string[]): ToolHandler {
  return {
    name,
    description: name,
    async execute(_input) {
      calls.push(name);
      return JSON.stringify(result);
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

describe('investigateCrashLoopNewImage', () => {
  test('calls exactly list_pods, list_deployments, list_events in that order, regardless of tool-output content', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      // Real, ReplicaSet-generated pod name (never the literal 'checkout') — deliberately
      // chosen to prove the THIRD BLOCKING finding's exact bug is prevented: a canned
      // triage.subject.pod value ('checkout', below) can never equal this name, so
      // findSubjectPod must resolve via the orbital.dev/incident-id label, not via name.
      jsonTool('list_pods', { pods: [{ name: 'checkout-7d9f4c9b8-x2k1p', labels: { app: 'checkout', 'orbital.dev/incident-id': 'crash-loop-new-image' }, containerStatuses: [{ name: 'checkout', state: { waiting: { reason: 'CrashLoopBackOff' } }, image: 'checkout:1.3.0' }] }] }, calls),
      jsonTool('list_deployments', { deployments: [{ name: 'checkout', previousImageAnnotation: 'checkout:1.2.0', containers: [{ name: 'checkout', image: 'checkout:1.3.0' }] }] }, calls),
      jsonTool('list_events', { events: [{ reason: 'Pulled', message: 'Successfully pulled image "checkout:1.3.0"' }] }, calls),
    ]);
    const triageResponse = { incidentDetected: true, subject: { namespace: 'orbital-evals', pod: 'checkout', incidentId: 'crash-loop-new-image', image: 'checkout:1.3.0' }, summary: 'crash-loop after new image', supportingEvidenceIds: ['E1'], confidence: 0.9 };
    const verdictResponse = { whatHappened: 'checkout entered CrashLoopBackOff shortly after image checkout:1.3.0 was pulled, replacing checkout:1.2.0.', title: 'Crash loop after new image', severity: 'HIGH', confidenceRationale: 'Deployment annotation confirms the prior image; pod status confirms the crash loop.', checked: [], recommendation: { action: 'Roll back to checkout:1.2.0.', suggestedManifests: [], blastRadius: 'checkout deployment only.', reversibility: 'reversible' } };

    const appendedEntries: unknown[] = [];
    const store = { append: vi.fn(async (entry: unknown) => { appendedEntries.push(entry); return entry; }) } as any;

    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateCrashLoopNewImage(ctx);

    expect(calls).toEqual(['list_pods', 'list_deployments', 'list_events']);
    expect(verdict.affectedAsset.pod).toBe('checkout');
    expect(verdict.whatHappened).toContain('CrashLoopBackOff');
    expect(verdict.evidence.length).toBeGreaterThan(0);
    // THIRD fresh-review-pass fix: evidence.rawFields is resolved via the real
    // orbital.dev/incident-id pod label, matching the real generated pod name
    // ('checkout-7d9f4c9b8-x2k1p') even though triage.subject.pod ('checkout') does not
    // equal it — proving the THIRD BLOCKING finding's exact bug is now prevented — and never
    // the full {pods:[...]} wrapper. See Fresh Review Resolution, THIRD BLOCKING finding, and
    // find-subject-pod.ts.
    expect(verdict.evidence[0].rawFields).toMatchObject({ name: 'checkout-7d9f4c9b8-x2k1p' });
    expect(verdict.evidence[0].rawFields).not.toHaveProperty('pods');
    // Hard rule: every verdict is appended to the evidence log before it is returned.
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(appendedEntries[0]).toMatchObject({ tool: 'verdict.append' });
  });

  test('clean (non-triggering) fixture: produces a ruled-out Checked entry instead of silently omitting the check', async () => {
    // Edge-case catalog: "each investigation must produce a Checked 'ruled out' entry ...
    // for at least one non-triggering investigation" — this is the P2.8 case establishing
    // the pattern; P2.9 adds the equivalent case for its own 3 investigations (Fresh Review
    // Resolution, ADVISORY 2). Same tool-call sequence, same fixed-sequence assertion — only
    // the tool *content* and the scripted triage/verdict responses differ from the triggering
    // case above, proving the investigation's tool-call logic branches on nothing but
    // ctx.namespace even in the non-triggering path.
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout-7d9', labels: { app: 'checkout', 'orbital.dev/incident-id': 'crash-loop-new-image' }, containerStatuses: [{ name: 'checkout', state: { running: {} }, image: 'checkout:1.3.0' }] }] }, calls),
      jsonTool('list_deployments', { deployments: [{ name: 'checkout', previousImageAnnotation: undefined, containers: [{ name: 'checkout', image: 'checkout:1.3.0' }] }] }, calls),
      jsonTool('list_events', { events: [] }, calls),
    ]);
    const triageResponse = { incidentDetected: false, subject: { namespace: 'orbital-evals', pod: 'checkout-7d9', incidentId: 'crash-loop-new-image', image: 'checkout:1.3.0' }, summary: 'checkout-7d9 is Running with no crash-loop condition observed.', supportingEvidenceIds: ['E1'], confidence: 0.95 };
    const verdictResponse = { whatHappened: 'No crash-loop-with-new-image condition was found for checkout-7d9 in this check.', title: 'No crash-loop detected', severity: 'LOW', confidenceRationale: 'containerStatuses show state.running, not waiting/CrashLoopBackOff.', checked: [{ claim: 'checkout-7d9 is in a crash-loop after a new image was pulled', reason: 'containerStatuses show state.running; no CrashLoopBackOff waiting reason observed.', reassuring: true }], recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' } };

    const store = { append: vi.fn(async (entry: unknown) => entry) } as any;
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateCrashLoopNewImage(ctx);

    expect(calls).toEqual(['list_pods', 'list_deployments', 'list_events']);
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
  });
});
