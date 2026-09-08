import { describe, expect, it, vi } from 'vitest';
import type { ChatRequest, ChatResponse, LLMClient, StreamEvent } from '@ai-craft/agent-llm';
import { createModelRouter, LocalModelUnavailableError } from './model-router.js';

function makeClient(opts: {
  id: string;
  throws?: boolean;
  onChat?: (req: ChatRequest) => void;
}): LLMClient {
  const client: LLMClient = {
    provider: 'fake',
    auth: 'api-key',
    model: { id: opts.id, tier: 'routine' },
    with() {
      return client;
    },
    async chat(req: ChatRequest): Promise<ChatResponse> {
      opts.onChat?.(req);
      if (opts.throws) {
        throw new Error(`${opts.id} unreachable`);
      }
      return {
        content: [{ type: 'text', text: `response from ${opts.id}` }],
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: 'end_turn',
      };
    },
    async *stream(): AsyncGenerator<StreamEvent> {
      if (opts.throws) {
        throw new Error(`${opts.id} unreachable`);
      }
      yield { type: 'stop', stopReason: 'end_turn' };
    },
    cacheControl(block) {
      return block;
    },
  };
  return client;
}

const REQ: ChatRequest = { messages: [{ role: 'user', content: 'hi' }] };

describe("createModelRouter with fallback: 'fail' (default)", () => {
  it('succeeds via local without ever calling byo, and rejects with a typed error naming the local endpoint when local fails, without ever calling byo', async () => {
    const byoChat = vi.fn();
    const byo = makeClient({ id: 'byo-model', onChat: byoChat });

    const workingLocal = makeClient({ id: 'local-model-a' });
    const workingRouter = createModelRouter({ local: workingLocal, byo });
    const okResult = await workingRouter.chat(REQ);
    expect(okResult.content).toEqual([{ type: 'text', text: 'response from local-model-a' }]);
    expect(byoChat).not.toHaveBeenCalled();

    const failingLocal = makeClient({ id: 'local-model-b', throws: true });
    const failingRouter = createModelRouter({ local: failingLocal, byo });

    await expect(failingRouter.chat(REQ)).rejects.toThrow(LocalModelUnavailableError);
    await expect(failingRouter.chat(REQ)).rejects.toThrow(/local-model-b/);
    expect(byoChat).not.toHaveBeenCalled();
  });
});

describe("createModelRouter with fallback: 'byo'", () => {
  it('succeeds via local without ever calling byo, and delegates to byo (calling onFallback) when local fails', async () => {
    const byoChat = vi.fn();
    const byo = makeClient({ id: 'byo-model', onChat: byoChat });

    const workingLocal = makeClient({ id: 'local-model-a' });
    const workingRouter = createModelRouter({ local: workingLocal, byo, fallback: 'byo' });
    const okResult = await workingRouter.chat(REQ);
    expect(okResult.content).toEqual([{ type: 'text', text: 'response from local-model-a' }]);
    expect(byoChat).not.toHaveBeenCalled();

    const failingLocal = makeClient({ id: 'local-model-b', throws: true });
    const onFallback = vi.fn();
    const failingRouter = createModelRouter({
      local: failingLocal,
      byo,
      fallback: 'byo',
      onFallback,
    });

    const fallbackResult = await failingRouter.chat(REQ);
    expect(fallbackResult.content).toEqual([{ type: 'text', text: 'response from byo-model' }]);
    expect(byoChat).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });
});
