// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/budget.spec.ts
import { describe, it, expect, vi } from 'vitest';
import type { Usage } from '@ai-craft/agent-llm';
import { BudgetGate, ledgerUsdBreakdown } from './budget.js';

// Sonnet rates: $3/Mtok in, $15/Mtok out (default fallback when model unknown)
const SONNET_IN = 3;
const SONNET_OUT = 15;

describe('BudgetGate (cache-aware cost formula)', () => {
  it('credits cache reads at 0.10x base input rate (api-key, sonnet)', async () => {
    const gate = new BudgetGate({
      auth: 'api-key',
      maxUsd: 0.000001, // tiny budget to force halt logic to evaluate
      model: 'claude-sonnet-4-6',
    });
    // Anthropic returns input_tokens / cache_read / cache_creation as
    // NON-OVERLAPPING buckets. To isolate the cache-read multiplier we set
    // inputTokens: 0 (no fresh input on this synthetic record).
    const usage: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 1000,
      cacheCreationTokens: 0,
    };
    gate.recordUsage(usage);
    // Cost = 1000 * 3 * 0.10 / 1e6 = 0.0003 USD
    const expectedCostUsd = (1000 * SONNET_IN * 0.1) / 1_000_000;
    expect(gate.estimatedUsd()).toBeCloseTo(expectedCostUsd, 12);
  });

  it('charges cache creation writes at 1.25x base input rate (5m default)', async () => {
    const gate = new BudgetGate({
      auth: 'api-key',
      model: 'claude-sonnet-4-6',
    });
    // Non-overlapping buckets — isolate cache-creation multiplier with inputTokens: 0.
    const usage: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 1000,
    };
    gate.recordUsage(usage);
    // Cost = 1000 * 3 * 1.25 / 1e6 = 0.00375 USD
    const expectedCostUsd = (1000 * SONNET_IN * 1.25) / 1_000_000;
    expect(gate.estimatedUsd()).toBeCloseTo(expectedCostUsd, 12);
  });

  it('warns once per unknown model and falls back to Sonnet rates', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Use a unique-per-test model id so module-level dedupe doesn't
    // suppress the first warn from interfering with other tests.
    const unknownModel = 'totally-unknown-model-xyz-' + Math.random().toString(36).slice(2);
    const gate = new BudgetGate({
      auth: 'api-key',
      model: unknownModel,
    });
    gate.recordUsage({ inputTokens: 1000, outputTokens: 0 });
    // First estimatedUsd() call triggers the lazy fallback warn
    void gate.estimatedUsd();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toMatch(/unknown model.*Sonnet/i);
    expect(warnSpy.mock.calls[0]?.[0]).toContain(unknownModel);
    // Second call same model: NO additional warn (deduped per process)
    gate.recordUsage({ inputTokens: 1000, outputTokens: 0 });
    void gate.estimatedUsd();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Numeric fallback still correct: total input now 2000 tokens at Sonnet $3/Mtok.
    const expected = (2000 * SONNET_IN) / 1_000_000;
    expect(gate.estimatedUsd()).toBeCloseTo(expected, 9);
    warnSpy.mockRestore();
  });

  it('uses per-model rates when model is known (opus pricing)', async () => {
    const gate = new BudgetGate({
      auth: 'api-key',
      model: 'claude-opus-4-7',
    });
    const usage: Usage = {
      inputTokens: 1_000_000,
      outputTokens: 0,
    };
    gate.recordUsage(usage);
    // Opus = $15 / Mtok input
    expect(gate.estimatedUsd()).toBeCloseTo(15, 6);
  });

  it('subscription auth still short-circuits (halt:false) regardless of cache fields', async () => {
    const gate = new BudgetGate({
      auth: 'subscription',
      maxUsd: 0.0000001,
      model: 'claude-opus-4-7',
    });
    const usage: Usage = {
      inputTokens: 100_000,
      outputTokens: 50_000,
      cacheReadTokens: 80_000,
      cacheCreationTokens: 10_000,
    };
    gate.recordUsage(usage);
    const result = await gate.check();
    expect(result.halt).toBe(false);
  });

  it('treats inputTokens as fresh-only (no double-discount): correct Anthropic billing', async () => {
    // Anthropic's `usage.input_tokens` is ALREADY the fresh-only counter.
    // `cache_creation_input_tokens` and `cache_read_input_tokens` are SEPARATE,
    // non-overlapping buckets. We must NOT subtract them from inputTokens.
    // SDK doc: node_modules/@anthropic-ai/sdk/resources/messages/messages.d.ts:649-650
    //   "Total input tokens in a request is the **summation** of `input_tokens`,
    //    `cache_creation_input_tokens`, and `cache_read_input_tokens`."
    const gate = new BudgetGate({
      auth: 'api-key',
      model: 'claude-sonnet-4-6',
    });
    const usage: Usage = {
      inputTokens: 10_000, // FRESH only, per Anthropic
      outputTokens: 500,
      cacheReadTokens: 7000,
      cacheCreationTokens: 1000,
    };
    gate.recordUsage(usage);
    // Expected: (10000*3 + 7000*3*0.10 + 1000*3*1.25)/1e6 = (30000 + 2100 + 3750)/1e6 = 35850/1e6
    // output: 500*15/1e6 = 7500/1e6
    const expectedInput =
      (10_000 * SONNET_IN + 7000 * SONNET_IN * 0.1 + 1000 * SONNET_IN * 1.25) /
      1_000_000;
    const expectedOutput = (500 * SONNET_OUT) / 1_000_000;
    expect(gate.estimatedUsd()).toBeCloseTo(expectedInput + expectedOutput, 12);
  });

  it('matches cassette anthropic-apikey first-call usage shape', () => {
    // First-call usage from packages/agent-llm/src/cassettes/anthropic-apikey.json:
    //   input_tokens=25, cache_creation_input_tokens=150, cache_read_input_tokens=0,
    //   output_tokens=8 (we use 8 to match the plan; cassette says 11 — both fine
    //   for arithmetic, but plan locked in 8 — use 8 for the regression).
    // Expected: (25*3 + 0*3*0.10 + 150*3*1.25 + 8*15)/1e6
    //         = (75 + 0 + 562.5 + 120)/1e6
    //         = 757.5/1e6 = 0.0007575
    const gate = new BudgetGate({ auth: 'api-key', maxUsd: 1, model: 'claude-sonnet-4-6' });
    gate.recordUsage({
      inputTokens: 25,
      outputTokens: 8,
      cacheCreationTokens: 150,
      cacheReadTokens: 0,
    });
    expect(gate.estimatedUsd()).toBeCloseTo(0.0007575, 7);
  });

  it('halts when cache-aware estimated cost exceeds maxUsd', async () => {
    const gate = new BudgetGate({
      auth: 'api-key',
      maxUsd: 0.001, // $0.001 cap
      model: 'claude-sonnet-4-6',
    });
    // 1M tokens * $3 / 1e6 = $3 — well over $0.001
    gate.recordUsage({ inputTokens: 1_000_000, outputTokens: 0 });
    const result = await gate.check();
    expect(result.halt).toBe(true);
    expect(result.reason).toBe('budget');
  });

  it('accepts single-arg recordUsage(Usage) (no cache fields = backward compatible)', async () => {
    const gate = new BudgetGate({ auth: 'api-key', model: 'claude-sonnet-4-6' });
    const usage: Usage = { inputTokens: 1000, outputTokens: 100 };
    gate.recordUsage(usage);
    const expected = (1000 * SONNET_IN + 100 * SONNET_OUT) / 1_000_000;
    expect(gate.estimatedUsd()).toBeCloseTo(expected, 12);
  });

  it('ledgerUsdBreakdown matches BudgetGate for a single mixed slice', () => {
    const usage: Usage = {
      inputTokens: 500,
      outputTokens: 50,
      cacheReadTokens: 300,
      cacheCreationTokens: 100,
    };
    const breakdown = ledgerUsdBreakdown(usage, 'claude-sonnet-4-6');
    const gate = new BudgetGate({ model: 'claude-sonnet-4-6' });
    gate.recordUsage(usage);
    expect(gate.estimatedUsd()).toBeCloseTo(breakdown.estimatedUsdActual, 12);
  });

  it('recordUsage ttl 1h applies 2.0x cache-write multiplier vs 1.25x for default 5m', () => {
    const gate5m = new BudgetGate({ auth: 'api-key', model: 'claude-sonnet-4-6' });
    gate5m.recordUsage({ inputTokens: 0, outputTokens: 0, cacheCreationTokens: 1000 }, {});
    const gate1h = new BudgetGate({ auth: 'api-key', model: 'claude-sonnet-4-6' });
    gate1h.recordUsage({ inputTokens: 0, outputTokens: 0, cacheCreationTokens: 1000 }, { ttl: '1h' });
    expect(gate5m.estimatedUsd()).toBeCloseTo((1000 * SONNET_IN * 1.25) / 1_000_000, 12);
    expect(gate1h.estimatedUsd()).toBeCloseTo((1000 * SONNET_IN * 2.0) / 1_000_000, 12);
  });
});
