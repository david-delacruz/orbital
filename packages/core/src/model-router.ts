import type { ChatRequest, ChatResponse, LLMClient, StreamEvent } from '@ai-craft/agent-llm';

/**
 * Thrown when the local model endpoint is unreachable and `fallback: 'fail'`
 * (the default) is in effect — cluster data must never silently leave the
 * local model without the operator explicitly opting into `fallback: 'byo'`.
 */
export class LocalModelUnavailableError extends Error {
  constructor(
    readonly localEndpoint: string,
    override readonly cause: unknown,
  ) {
    super(`Local model endpoint unavailable: ${localEndpoint}`);
    this.name = 'LocalModelUnavailableError';
  }
}

export interface CreateModelRouterOpts {
  local: LLMClient;
  byo: LLMClient;
  /** 'fail' (default): reject naming the local endpoint, never call byo.
   *  'byo': delegate to byo and report via onFallback. */
  fallback?: 'byo' | 'fail';
  /** Identifier for the local endpoint used in LocalModelUnavailableError's
   *  message. Defaults to `local.model.id` when not provided. */
  localEndpoint?: string;
  onFallback?: (reason: unknown) => void;
}

/**
 * Wraps a local `LLMClient` and a BYO (bring-your-own) `LLMClient` behind a
 * single `LLMClient`. Always tries `local` first. On rejection, either
 * rejects with a typed `LocalModelUnavailableError` (fallback: 'fail',
 * default) or delegates to `byo` and reports via `onFallback` (fallback:
 * 'byo'). `byo` is never called unless `local` fails.
 */
export function createModelRouter(opts: CreateModelRouterOpts): LLMClient {
  const { local, byo } = opts;
  const fallback = opts.fallback ?? 'fail';
  const localEndpoint = opts.localEndpoint ?? local.model.id;

  async function withFallback<T>(runLocal: () => Promise<T>, runByo: () => Promise<T>): Promise<T> {
    try {
      return await runLocal();
    } catch (error) {
      if (fallback === 'byo') {
        opts.onFallback?.(error);
        return await runByo();
      }
      throw new LocalModelUnavailableError(localEndpoint, error);
    }
  }

  const router: LLMClient = {
    provider: local.provider,
    auth: local.auth,
    model: local.model,

    with(overrides) {
      return createModelRouter({
        ...opts,
        local: local.with(overrides),
        byo: byo.with(overrides),
      });
    },

    chat(req: ChatRequest): Promise<ChatResponse> {
      return withFallback(
        () => local.chat(req),
        () => byo.chat(req),
      );
    },

    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      let yieldedAny = false;
      try {
        for await (const ev of local.stream(req)) {
          yieldedAny = true;
          yield ev;
        }
        return;
      } catch (error) {
        if (yieldedAny) {
          // Some events already reached the caller — this stream cannot be
          // silently restarted from byo without duplicating/reordering
          // already-delivered chunks. Terminal error for this call, same as
          // a real streaming API losing its connection mid-response.
          throw error;
        }
        if (fallback === 'byo') {
          opts.onFallback?.(error);
          yield* byo.stream(req);
          return;
        }
        throw new LocalModelUnavailableError(localEndpoint, error);
      }
    },

    cacheControl(block) {
      return local.cacheControl(block);
    },
  };

  return router;
}
