import type { LLMClient, Usage } from '@ai-craft/agent-llm';

/**
 * A deterministic, fully-typed fake LLMClient (no `as any`/`as unknown as` cast) — same shape as
 * `instrument-client.spec.ts`'s own local `fakeClient()`, extracted here since it is reused across
 * `run.spec.ts` and any future orchestrator spec needing a fake client (rule of three, same
 * convention `packages/orbit-workloads/src/investigations/test-helpers.ts` already established).
 */
export function fakeLLMClient(usage: Usage = { inputTokens: 1, outputTokens: 1 }, modelId = 'stub-model'): LLMClient {
  return {
    provider: 'openai',
    auth: 'api-key',
    model: { id: modelId, tier: 'routine' },
    with: (_overrides) => fakeLLMClient(usage, modelId),
    chat: async () => ({ content: [{ type: 'text', text: 'ok' }], usage, stopReason: 'end_turn' }),
    stream: async function* () {},
    cacheControl: (b) => b,
  };
}
