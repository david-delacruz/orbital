/** Builds the triage and verdict LLM clients from a parsed ModelConfig.
 *
 *  Invariants (plan D4/D5/D7, proven in model-clients.spec.ts):
 *  - The Anthropic factory is only ever called with a non-empty real key and never with a
 *    credentials path, so agent-llm's resolveAuth cannot read a credentials file or the
 *    ANTHROPIC_API_KEY of the host. A missing key yields an "unconfigured" client that rejects
 *    ModelNotConfiguredError without any network I/O (classifyFailure turns it into a fixed cause).
 *  - Requests of EVERY client built here (anthropic, openai, openai-compatible, local tier) carry
 *    maxTokens >= MIN_MAX_TOKENS: agent-llm defaults to 1024, and 5.x models and LiteLLM-fronted
 *    models think adaptively, which would eat the budget and truncate the JSON answer.
 *  - A reply that still stops at max_tokens is rejected with ModelOutputTruncatedError (a fixed
 *    readable cause) instead of failing later as a truncated-JSON SyntaxError.
 *  - With a local tier, triage keeps the existing fail-closed router; without one, triage runs on
 *    the BYO client with the cheaper triage model. */

import { createAnthropic, createOpenAI } from '@ai-craft/agent-llm';
import type { LLMClient, ChatRequest, StreamEvent, LLMProvider } from '@ai-craft/agent-llm';
import { ModelOutputTruncatedError } from '@orbital/core';
import { createTriageClient } from '@orbital/orbit-workloads';
import { MODEL_AGENTS, gatewayNotes, resolveAgentModelConfig, type ModelAgent, type ModelConfig } from './model-config.js';

export const MIN_MAX_TOKENS = 16000;
/** @deprecated kept for compatibility; the floor now applies to every provider. */
export const ANTHROPIC_MIN_MAX_TOKENS = MIN_MAX_TOKENS;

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

/** Spread-wraps a client (they are plain objects) so every chat() sends at least `floor` tokens and
 *  a reply cut off at max_tokens is rejected as ModelOutputTruncatedError. */
function withMaxTokensFloor(client: LLMClient, floor: number): LLMClient {
  return {
    ...client,
    chat: async (req: ChatRequest) => {
      const res = await client.chat({ ...req, maxTokens: Math.max(req.maxTokens ?? 0, floor) });
      if (res.stopReason === 'max_tokens') throw new ModelOutputTruncatedError();
      return res;
    },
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
      return withMaxTokensFloor(factories.anthropic({ apiKey: byo.apiKey, model, tier: 'routine' }), MIN_MAX_TOKENS);
    }
    if (byo.provider === 'openai') {
      if (byo.keyState !== 'set') return unconfiguredClient('openai', model);
      return withMaxTokensFloor(factories.openai({ apiKey: byo.apiKey, model, tier: 'routine' }), MIN_MAX_TOKENS);
    }
    return withMaxTokensFloor(
      factories.openai({ apiKey: byo.apiKey, baseUrl: byo.baseUrl as string, model, tier: 'routine' }),
      MIN_MAX_TOKENS,
    );
  };

  const verdictClient = buildByo(byo.model);

  let triageClient: LLMClient;
  if (cfg.local) {
    triageClient = createTriageClient({
      local: withMaxTokensFloor(
        factories.openai({ apiKey: cfg.local.apiKey, baseUrl: cfg.local.baseUrl, model: cfg.local.model, tier: 'routine' }),
        MIN_MAX_TOKENS,
      ),
      emergencyFallback: buildByo(byo.model),
      fallback: cfg.fallback,
    });
  } else {
    if (cfg.fallback === 'byo') notes.push('fallback has no effect without models.local.baseUrl');
    triageClient = buildByo(byo.triageModel);
  }

  return { triageClient, verdictClient, notes };
}

export interface AgentModelClients { triageClient: LLMClient; verdictClient: LLMClient }

/** One triage/verdict client pair per agent (ADR 0017). Agents without an override share the
 *  global pair, so an install that sets no override builds exactly the clients it built before.
 *  Every pair is built by buildModelClients, so the key, max-tokens and fail-closed invariants hold
 *  for each agent, including agents on a named gateway (its endpoint and key replace models.byo). */
export function buildAgentModelClients(
  cfg: ModelConfig,
  factories: ModelClientFactories = DEFAULT_FACTORIES,
): { global: AgentModelClients; agents: Record<ModelAgent, AgentModelClients>; notes: string[] } {
  const { notes: globalNotes, ...global } = buildModelClients(cfg, factories);
  const notes = [...globalNotes, ...gatewayNotes(cfg)];
  const agents = {} as Record<ModelAgent, AgentModelClients>;
  for (const agent of MODEL_AGENTS) {
    if (!cfg.agents[agent]) { agents[agent] = global; continue; }
    const { triageClient, verdictClient } = buildModelClients(resolveAgentModelConfig(cfg, agent), factories);
    agents[agent] = { triageClient, verdictClient };
  }
  return { global, agents, notes };
}
