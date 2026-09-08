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

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A client whose stream() yields events only as each corresponding gate promise resolves,
 *  so tests can assert incremental delivery timing rather than all-at-once buffering. */
function makeGatedStreamClient(events: StreamEvent[], gates: Array<{ promise: Promise<void> }>): LLMClient {
  const client: LLMClient = {
    provider: 'fake',
    auth: 'api-key',
    model: { id: 'gated-local', tier: 'routine' },
    with() {
      return client;
    },
    async chat(): Promise<ChatResponse> {
      throw new Error('not used');
    },
    async *stream(): AsyncGenerator<StreamEvent> {
      for (let i = 0; i < events.length; i++) {
        await gates[i]!.promise;
        yield events[i]!;
      }
    },
    cacheControl(block) {
      return block;
    },
  };
  return client;
}

/** A client whose stream() yields some events then throws — for testing the
 *  "already yielded, cannot silently fall back" terminal-error path. */
function makeStreamThatYieldsThenThrows(events: StreamEvent[], error: Error): LLMClient {
  const client: LLMClient = {
    provider: 'fake',
    auth: 'api-key',
    model: { id: 'partial-local', tier: 'routine' },
    with() {
      return client;
    },
    async chat(): Promise<ChatResponse> {
      throw new Error('not used');
    },
    async *stream(): AsyncGenerator<StreamEvent> {
      for (const ev of events) {
        yield ev;
      }
      throw error;
    },
    cacheControl(block) {
      return block;
    },
  };
  return client;
}

describe('createModelRouter stream()', () => {
  it('yields local events incrementally as they arrive, not all at once after local completes', async () => {
    const events: StreamEvent[] = [
      { type: 'stop', stopReason: 'end_turn' },
      { type: 'stop', stopReason: 'end_turn' },
    ];
    const gateA = deferred<void>();
    const gateB = deferred<void>();
    const local = makeGatedStreamClient(events, [gateA, gateB]);
    const byo = makeClient({ id: 'byo-model' });
    const router = createModelRouter({ local, byo });

    const iterator = router.stream(REQ)[Symbol.asyncIterator]();

    // First event is not available until its gate resolves.
    const firstResultPromise = iterator.next();
    let firstSettled = false;
    void firstResultPromise.then(() => {
      firstSettled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(firstSettled).toBe(false);

    gateA.resolve();
    const firstResult = await firstResultPromise;
    expect(firstResult).toEqual({ done: false, value: events[0] });

    // Second event similarly isn't available until ITS gate resolves — proves
    // events surface one at a time, not buffered until the whole stream ends.
    const secondResultPromise = iterator.next();
    let secondSettled = false;
    void secondResultPromise.then(() => {
      secondSettled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    gateB.resolve();
    const secondResult = await secondResultPromise;
    expect(secondResult).toEqual({ done: false, value: events[1] });

    const finalResult = await iterator.next();
    expect(finalResult.done).toBe(true);
  });

  it("falls back to byo cleanly when local fails before yielding anything, fallback: 'byo'", async () => {
    const byoEvent: StreamEvent = { type: 'stop', stopReason: 'end_turn' };
    const local = makeClient({ id: 'local-model', throws: true });
    const byoChat = vi.fn();
    const byo = makeClient({ id: 'byo-model', onChat: byoChat });
    const onFallback = vi.fn();
    const router = createModelRouter({ local, byo, fallback: 'byo', onFallback });

    const collected: StreamEvent[] = [];
    for await (const ev of router.stream(REQ)) {
      collected.push(ev);
    }

    expect(collected).toEqual([byoEvent]);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it("rejects without ever calling byo when local fails before yielding anything, fallback: 'fail' (default)", async () => {
    const local = makeClient({ id: 'local-model', throws: true });
    const byoStream = vi.fn();
    const byo: LLMClient = {
      provider: 'fake',
      auth: 'api-key',
      model: { id: 'byo-model', tier: 'routine' },
      with() {
        return byo;
      },
      async chat(): Promise<ChatResponse> {
        throw new Error('not used');
      },
      async *stream(): AsyncGenerator<StreamEvent> {
        byoStream();
        yield { type: 'stop', stopReason: 'end_turn' };
      },
      cacheControl(block) {
        return block;
      },
    };
    const router = createModelRouter({ local, byo });

    const collectAll = async () => {
      const out: StreamEvent[] = [];
      for await (const ev of router.stream(REQ)) {
        out.push(ev);
      }
      return out;
    };

    await expect(collectAll()).rejects.toThrow(LocalModelUnavailableError);
    expect(byoStream).not.toHaveBeenCalled();
  });

  it('terminates with the raw local error (no fallback) when local fails AFTER yielding some events, even with fallback: byo', async () => {
    const partialError = new Error('local-model stream dropped mid-way');
    const local = makeStreamThatYieldsThenThrows(
      [{ type: 'stop', stopReason: 'end_turn' }],
      partialError,
    );
    const byoStream = vi.fn();
    const byo: LLMClient = {
      provider: 'fake',
      auth: 'api-key',
      model: { id: 'byo-model', tier: 'routine' },
      with() {
        return byo;
      },
      async chat(): Promise<ChatResponse> {
        throw new Error('not used');
      },
      async *stream(): AsyncGenerator<StreamEvent> {
        byoStream();
        yield { type: 'stop', stopReason: 'end_turn' };
      },
      cacheControl(block) {
        return block;
      },
    };
    const onFallback = vi.fn();
    const router = createModelRouter({ local, byo, fallback: 'byo', onFallback });

    const iterator = router.stream(REQ)[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first).toEqual({ done: false, value: { type: 'stop', stopReason: 'end_turn' } });

    await expect(iterator.next()).rejects.toThrow(partialError);
    expect(byoStream).not.toHaveBeenCalled();
    expect(onFallback).not.toHaveBeenCalled();
  });
});
