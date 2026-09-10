import { describe, test, expect, vi } from 'vitest';
import type { LLMClient, ChatRequest, ChatResponse } from '@ai-craft/agent-llm';
import { LocalModelUnavailableError } from '@orbital/core';
import { createTriageClient } from './model-tier.js';

function fakeClient(id: string, throws = false): LLMClient {
  const client: LLMClient = {
    provider: 'openai', auth: 'api-key', model: { id, tier: 'routine' },
    with() { return client; },
    async chat(_req: ChatRequest): Promise<ChatResponse> {
      if (throws) throw new Error(`${id} unreachable`);
      return { content: [{ type: 'text', text: `from ${id}` }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' };
    },
    async *stream() { yield { type: 'stop', stopReason: 'end_turn' }; },
    cacheControl(block) { return block; },
  };
  return client;
}

describe('createTriageClient (identity orbit)', () => {
  test('fails closed with LocalModelUnavailableError when the local triage endpoint is down (never silently escalates to byo)', async () => {
    const local = fakeClient('local-triage', true);
    const byo = fakeClient('byo-emergency');
    const client = createTriageClient({ local, emergencyFallback: byo });
    await expect(client.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(LocalModelUnavailableError);
  });

  test('uses the local endpoint when available, never calling the emergency fallback', async () => {
    const local = fakeClient('local-triage');
    const byoChat = vi.fn<LLMClient['chat']>();
    const byo: LLMClient = { ...fakeClient('byo-emergency'), chat: byoChat };
    const client = createTriageClient({ local, emergencyFallback: byo });
    const result = await client.chat({ messages: [{ role: 'user', content: 'x' }] });
    expect(result.content).toEqual([{ type: 'text', text: 'from local-triage' }]);
    expect(byoChat).not.toHaveBeenCalled();
  });
});
