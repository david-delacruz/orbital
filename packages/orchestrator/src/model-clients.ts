/** Builds the triage and verdict LLM clients from a parsed ModelConfig.
 *
 *  Invariants (plan D4/D5/D7, proven in model-clients.spec.ts):
 *  - The Anthropic factory is only ever called with a non-empty real key and never with a
 *    credentials path, so agent-llm's resolveAuth cannot read a credentials file or the
 *    ANTHROPIC_API_KEY of the host. A missing key yields an "unconfigured" client that rejects
 *    ModelNotConfiguredError without any network I/O (classifyFailure turns it into a fixed cause).
 *  - Anthropic requests always carry maxTokens >= ANTHROPIC_MIN_MAX_TOKENS: agent-llm defaults to
 *    1024 and 5.x models think adaptively, which would eat the budget and truncate the JSON answer.
 *  - With a local tier, triage keeps the existing fail-closed router; without one, triage runs on
 *    the BYO client with the cheaper triage model. */

import { createAnthropic, createOpenAI } from '@ai-craft/agent-llm';
import type { LLMClient, ChatRequest, StreamEvent, LLMProvider } from '@ai-craft/agent-llm';
import { createTriageClient } from '@orbital/orbit-workloads';
import type { ModelConfig } from './model-config.js';

export const ANTHROPIC_MIN_MAX_TOKENS = 16000;

export class ModelNotConfiguredError extends Error {
  override name = 'ModelNotConfiguredError';
}

export interface ModelClientFactories {
  openai: typeof createOpenAI;
  anthropic: typeof createAnthropic;
}

export const DEFAULT_FACTORIES: ModelClientFactories = { openai: createOpenAI, anthropic: createAnthropic };

function unconfiguredClient(provider: LLMProvider, model: string): LLMClient {
  const fail = (): never => {
    throw new ModelNotConfiguredError('model API key not configured');
  };
  return {
    provider, auth: 'api-key', model: { id: model, tier: 'routine' },
    with: (o) => unconfiguredClient(provider, o.model ?? model),
    chat: () => Promise.reject(new ModelNotConfiguredError('model API key not configured')),
    stream: (): AsyncIterable<StreamEvent> => fail(),
    cacheControl: (block) => block,
  };
}

/** Spread-wraps a client (they are plain objects) so every chat() sends at least `floor` tokens. */
function withMaxTokensFloor(client: LLMClient, floor: number): LLMClient {
  return {
    ...client,
    chat: (req: ChatRequest) => client.chat({ ...req, maxTokens: Math.max(req.maxTokens ?? 0, floor) }),
    stream: (req: ChatRequest) => client.stream({ ...req, maxTokens: Math.max(req.maxTokens ?? 0, floor) }),
    with: (o) => withMaxTokensFloor(client.with(o), floor),
  };
}

export function buildModelClients(
  cfg: ModelConfig,
  factories: ModelClientFactories = DEFAULT_FACTORIES,
): { triageClient: LLMClient; verdictClient: LLMClient; notes: string[] } {
  const { byo } = cfg;
  const notes: string[] = [];

  const buildByo = (model: string): LLMClient => {
    if (byo.provider === 'anthropic') {
      if (byo.keyState !== 'set') return unconfiguredClient('anthropic', model);
      return withMaxTokensFloor(
        factories.anthropic({ apiKey: byo.apiKey, model, tier: 'routine' }),
        ANTHROPIC_MIN_MAX_TOKENS,
      );
    }
    if (byo.provider === 'openai') {
      if (byo.keyState !== 'set') return unconfiguredClient('openai', model);
      return factories.openai({ apiKey: byo.apiKey, model, tier: 'routine' });
    }
    return factories.openai({ apiKey: byo.apiKey, baseUrl: byo.baseUrl as string, model, tier: 'routine' });
  };

  const verdictClient = buildByo(byo.model);

  let triageClient: LLMClient;
  if (cfg.local) {
    triageClient = createTriageClient({
      local: factories.openai({ apiKey: cfg.local.apiKey, baseUrl: cfg.local.baseUrl, model: cfg.local.model, tier: 'routine' }),
      emergencyFallback: buildByo(byo.model),
      fallback: cfg.fallback,
    });
  } else {
    if (cfg.fallback === 'byo') notes.push('fallback has no effect without models.local.baseUrl');
    triageClient = buildByo(byo.triageModel);
  }

  return { triageClient, verdictClient, notes };
}
