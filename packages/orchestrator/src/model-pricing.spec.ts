import { test, expect } from 'vitest';
import { ledgerUsdBreakdown } from '@orbital/core';
import { computeCost } from '@ai-craft/agent-observer';
import { lookupProfile } from '@ai-craft/agent-llm';
import { MODEL_PRICES, registerModelPricing } from './model-pricing.js';

test('registers Orbital prices so daily-cap estimates use real rates', () => {
  registerModelPricing();
  const usd = ledgerUsdBreakdown({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, 'claude-fable-5-1').estimatedUsdActual;
  expect(usd).toBeCloseTo(60, 6);
  expect(ledgerUsdBreakdown({ inputTokens: 1_000_000, outputTokens: 0 }, 'claude-haiku-4-5-20251001').estimatedUsdActual).toBeCloseTo(1, 6);
  expect(ledgerUsdBreakdown({ inputTokens: 1_000_000, outputTokens: 0 }, 'claude-haiku-5-5').estimatedUsdActual).toBeCloseTo(0.1, 6);
  expect(computeCost('anthropic', 'claude-sonnet-5-5', 1_000_000, 1_000_000)).toBeCloseTo(12, 6);
  expect(computeCost('openai', 'claude-sonnet-5', 1_000_000, 0)).toBeCloseTo(2, 6); // LiteLLM path labels provider 'openai'
});

test('registers an operator override for the configured byo model', () => {
  registerModelPricing({ model: 'gpt-x', inputUsdPerMtok: 1.5, outputUsdPerMtok: 6 });
  expect(computeCost('openai', 'gpt-x', 1_000_000, 1_000_000)).toBeCloseTo(7.5, 6);
  expect(ledgerUsdBreakdown({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, 'gpt-x').estimatedUsdActual).toBeCloseTo(7.5, 6);
});

test('table covers the documented Anthropic IDs', () => {
  expect(Object.keys(MODEL_PRICES).sort()).toEqual(['claude-fable-5-1', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5']);
});

test('an undated claude-haiku-4-5 ID is priced as Haiku 4.5 ($1/$5), not the $3/$15 fallback', () => {
  registerModelPricing();
  expect(MODEL_PRICES['claude-haiku-4-5']).toEqual({ in: 1, out: 5 });
  expect(computeCost('anthropic', 'claude-haiku-4-5', 1_000_000, 1_000_000)).toBeCloseTo(6, 6);
  expect(ledgerUsdBreakdown({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, 'claude-haiku-4-5').estimatedUsdActual).toBeCloseTo(6, 6);
});

test('claude-haiku-5-5 is priced at the <=100K-token card ($0.10/$0.50) and keeps the 128K output limit', () => {
  registerModelPricing();
  expect(MODEL_PRICES['claude-haiku-5-5']).toEqual({ in: 0.1, out: 0.5 });
  expect(computeCost('anthropic', 'claude-haiku-5-5', 1_000_000, 1_000_000)).toBeCloseTo(0.6, 6);
  expect(lookupProfile('claude-haiku-5-5').maxOutputTokens).toBe(128_000);
  expect(lookupProfile('claude-haiku-4-5').maxOutputTokens).toBe(64_000);
});
