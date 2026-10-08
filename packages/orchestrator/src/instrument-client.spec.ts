import { describe, test, expect, vi } from 'vitest';
import { EventBus } from '@ai-craft/agent-observer';
import type { LLMClient, Usage } from '@ai-craft/agent-llm';
import { BudgetGate, ContextGate } from '@orbital/core';
import { instrumentClient, ContextGateHaltError } from './instrument-client.js';

function fakeClient(usage: Usage, modelId = 'stub-model'): LLMClient {
  return {
    provider: 'openai',
    auth: 'api-key',
    model: { id: modelId, tier: 'routine' },
    with: (_o) => fakeClient(usage, modelId),
    chat: async () => ({ content: [{ type: 'text', text: 'ok' }], usage, stopReason: 'end_turn' }),
    stream: async function* () {},
    cacheControl: (b) => b,
  };
}

describe('instrumentClient', () => {
  test('records usage on both gates after a successful chat() call', async () => {
    const usage: Usage = { inputTokens: 100, outputTokens: 50 };
    const budgetGate = new BudgetGate({ maxUsd: 100, model: 'stub-model' });
    const contextGate = new ContextGate({ modelContext: 1000 });
    const client = instrumentClient(fakeClient(usage), {
      budgetGate, contextGate, bus: new EventBus(), runId: 'run-1',
    });
    await client.chat({ messages: [] });
    expect(contextGate.percentFull()).toBeCloseTo(150 / 1000);
  });

  test('emits a run_complete event on the shared bus with the client\'s own provider/model', async () => {
    const bus = new EventBus();
    const sink = { onEvent: vi.fn() };
    bus.register(sink);
    const client = instrumentClient(
      fakeClient({ inputTokens: 1, outputTokens: 1 }),
      { budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus, runId: 'run-2' },
    );
    await client.chat({ messages: [] });
    expect(sink.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'run_complete', provider: 'openai', model: 'stub-model', run_id: 'run-2',
        cost_usd: expect.any(Number),
      }),
    );
  });

  test('computes and emits a real, non-zero cost_usd for a known-priced model', async () => {
    const bus = new EventBus();
    const sink = { onEvent: vi.fn() };
    bus.register(sink);
    // gpt-4o-mini is a real entry in @ai-craft/agent-observer's PRICE_MAP: $0.15/1M input,
    // $0.60/1M output. 1,000,000 input + 1,000,000 output tokens => exactly $0.75.
    const usage: Usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    const client = instrumentClient(
      fakeClient(usage, 'gpt-4o-mini'),
      { budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus, runId: 'run-cost' },
    );
    await client.chat({ messages: [] });
    expect(sink.onEvent).toHaveBeenCalledWith(expect.objectContaining({ cost_usd: 0.75 }));
  });

  test('coalesces cost_usd to 0 (not null/undefined/NaN) for an unpriced model id', async () => {
    const bus = new EventBus();
    const sink = { onEvent: vi.fn() };
    bus.register(sink);
    const client = instrumentClient(
      fakeClient({ inputTokens: 100, outputTokens: 50 }, 'stub-model'),
      { budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus, runId: 'run-unpriced' },
    );
    await client.chat({ messages: [] });
    expect(sink.onEvent).toHaveBeenCalledWith(expect.objectContaining({ cost_usd: 0 }));
  });

  test('throws ContextGateHaltError and never calls the underlying client when context gate is halted', async () => {
    const contextGate = new ContextGate({ modelContext: 10 });
    contextGate.recordUsage({ inputTokens: 9, outputTokens: 0 }); // 90% full -> halt
    const underlying = fakeClient({ inputTokens: 1, outputTokens: 1 });
    const chatSpy = vi.spyOn(underlying, 'chat');
    const client = instrumentClient(underlying, {
      budgetGate: new BudgetGate(), contextGate, bus: new EventBus(), runId: 'run-3',
    });
    await expect(client.chat({ messages: [] })).rejects.toThrow(ContextGateHaltError);
    expect(chatSpy).not.toHaveBeenCalled();
  });

  test('forwards provider/auth/model/cacheControl unchanged', () => {
    const underlying = fakeClient({ inputTokens: 0, outputTokens: 0 });
    const client = instrumentClient(underlying, {
      budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus: new EventBus(), runId: 'run-4',
    });
    expect(client.provider).toBe('openai');
    expect(client.auth).toBe('api-key');
    expect(client.model).toEqual({ id: 'stub-model', tier: 'routine' });
  });

  test('round-trips .with() through another instrumented wrapper', async () => {
    const bus = new EventBus();
    const sink = { onEvent: vi.fn() };
    bus.register(sink);
    const client = instrumentClient(
      fakeClient({ inputTokens: 5, outputTokens: 5 }),
      { budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus, runId: 'run-5' },
    );
    const rebound = client.with({ tier: 'architect' });
    await rebound.chat({ messages: [] });
    expect(sink.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'run_complete', run_id: 'run-5' }),
    );
  });
  test('calls onModelCall once per chat() that passes the context gate, and not when the gate halts', async () => {
    const onModelCall = vi.fn();
    const client = instrumentClient(fakeClient({ inputTokens: 1, outputTokens: 1 }), {
      budgetGate: new BudgetGate(), contextGate: new ContextGate(), bus: new EventBus(), runId: 'run-calls', onModelCall,
    });
    await client.chat({ messages: [] });
    await client.with({ tier: 'architect' }).chat({ messages: [] });
    expect(onModelCall).toHaveBeenCalledTimes(2);

    const halted = new ContextGate({ modelContext: 100 });
    halted.recordUsage({ inputTokens: 100, outputTokens: 0 });
    const haltedCalls = vi.fn();
    const blocked = instrumentClient(fakeClient({ inputTokens: 1, outputTokens: 1 }), {
      budgetGate: new BudgetGate(), contextGate: halted, bus: new EventBus(), runId: 'run-halt', onModelCall: haltedCalls,
    });
    await expect(blocked.chat({ messages: [] })).rejects.toThrow(ContextGateHaltError);
    expect(haltedCalls).not.toHaveBeenCalled();
  });
});
