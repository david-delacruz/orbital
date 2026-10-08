/** Orbital-side model price table, registered once at process start.
 *
 *  Source: Anthropic first-party list prices (claude-api reference cached 2026-09-25), USD per
 *  million tokens. Remove once ../ai-craft model-profiles / agent-observer PRICE_MAP carry these
 *  (todo.md F1/F5). agent-llm prices unknown IDs at Sonnet 4.6 rates and underprices Haiku 4.5,
 *  which would skew the daily cap. Costs are also registered under the `openai/` key because the
 *  LiteLLM / OpenAI-compatible path labels its provider 'openai' even for Claude models. */

import { registerProfile } from '@ai-craft/agent-llm';
import { registerPrices } from '@ai-craft/agent-observer';

export const MODEL_PRICES: Record<string, { in: number; out: number }> = {
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-opus-5-5': { in: 4, out: 20 },
  'claude-haiku-4-5-20251001': { in: 1, out: 5 },
  'claude-haiku-4-5': { in: 1, out: 5 },
  // Haiku 5.5: $0.10/$0.50 per MTok for prompts <= 100K tokens; the card is $0.50/$2.50 beyond that.
  // The price maps are flat per-token rates and cannot tier by prompt size, so every call is priced
  // at the <=100K rate. Triage prompts stay far below 100K; an oversized prompt is under-estimated.
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-fable-5-1': { in: 10, out: 50 },
  'claude-sonnet-5': { in: 2, out: 10 },
};


export interface ModelPriceOverride {
  model: string;
  inputUsdPerMtok: number;
  outputUsdPerMtok: number;
}

function register(id: string, inUsd: number, outUsd: number, limits: { maxInputTokens: number; maxOutputTokens: number }): void {
  registerProfile({ id, ...limits, maxToolsPerCall: 128, inUsdPerMtok: inUsd, outUsdPerMtok: outUsd });
  const entry = { input: inUsd / 1e6, output: outUsd / 1e6 }; // agent-observer prices are USD per token
  registerPrices({ [`anthropic/${id}`]: entry, [`openai/${id}`]: entry });
}

/** Mutates agent-llm and agent-observer module-level price maps. Call once at startup. */
export function registerModelPricing(override?: ModelPriceOverride): void {
  for (const [id, price] of Object.entries(MODEL_PRICES)) {
    const limits = id.startsWith('claude-haiku-4-5') // Haiku 5.5 has 1M context / 128K output like the other 5.x models
      ? { maxInputTokens: 200_000, maxOutputTokens: 64_000 }
      : { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 };
    register(id, price.in, price.out, limits);
  }
  if (override) {
    register(override.model, override.inputUsdPerMtok, override.outputUsdPerMtok, { maxInputTokens: 200_000, maxOutputTokens: 64_000 });
  }
}
