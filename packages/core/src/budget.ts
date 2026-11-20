// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/budget.ts
import type { AuthMode, Usage } from '@ai-craft/agent-llm';
import { lookupProfile } from '@ai-craft/agent-llm';

export interface BudgetOpts {
  maxUsd?: number;
  auth?: AuthMode;
  /** Model id used for per-model rate lookup (cache-aware cost). */
  model?: string;
}

export interface RecordUsageOpts {
  /** TTL the caller asked for on cache writes; defaults to '5m'. */
  ttl?: '5m' | '1h';
}

export interface BudgetCheckResult {
  halt: boolean;
  reason?: 'budget' | 'rate-limit';
}

/** Cache write cost multipliers vs base input rate. */
export const CACHE_WRITE_MULTIPLIER = { '5m': 1.25, '1h': 2.0 } as const;
/** Cache read cost multiplier vs base input rate. */
export const CACHE_READ_MULTIPLIER = 0.1;

/**
 * Per-response USD estimate for ledger rows — matches {@link BudgetGate}
 * slice-by-slice arithmetic without mutating gate state.
 * Falls back to Sonnet rates for unknown models; emits a one-time console.warn per process per unique unknown model id (via lookupProfile).
 */
export function ledgerUsdBreakdown(
  usage: Usage,
  model: string | undefined,
  recordOpts: RecordUsageOpts = {},
): {
  estimatedUsdActual: number;
  estimatedUsdNoCache: number;
  savingsUsd: number;
} {
  const rate = lookupProfile(model);
  const baseIn = rate.inUsdPerMtok;
  const baseOut = rate.outUsdPerMtok;
  const cr = usage.cacheReadTokens ?? 0;
  const cc = usage.cacheCreationTokens ?? 0;
  const writeMult =
    recordOpts.ttl === '1h'
      ? CACHE_WRITE_MULTIPLIER['1h']
      : CACHE_WRITE_MULTIPLIER['5m'];
  const estimatedUsdActual =
    (usage.inputTokens * baseIn +
      cr * baseIn * CACHE_READ_MULTIPLIER +
      cc * baseIn * writeMult) /
      1_000_000 +
    (usage.outputTokens * baseOut) / 1_000_000;
  const inputLikeFresh = usage.inputTokens + cr + cc;
  const estimatedUsdNoCache =
    (inputLikeFresh * baseIn) / 1_000_000 + (usage.outputTokens * baseOut) / 1_000_000;
  return {
    estimatedUsdActual,
    estimatedUsdNoCache,
    savingsUsd: estimatedUsdNoCache - estimatedUsdActual,
  };
}

export class BudgetGate {
  private totalInputTokens = 0;
  private totalOutputTokens = 0;
  private totalCacheReadTokens = 0;
  private totalCacheCreationTokens5m = 0;
  private totalCacheCreationTokens1h = 0;
  private readonly maxUsd: number;
  private readonly isSubscription: boolean;
  private readonly model: string | undefined;

  constructor(opts: BudgetOpts = {}) {
    this.maxUsd = opts.maxUsd ?? Infinity;
    this.isSubscription = opts.auth === 'subscription';
    this.model = opts.model;
  }

  /**
   * Record a usage event. Optional second arg lets the caller declare the
   * cache TTL it requested (defaults to '5m'); used to charge cache writes
   * at the correct multiplier (1.25x for 5m, 2.0x for 1h).
   */
  recordUsage(usage: Usage, opts: RecordUsageOpts = {}): void {
    this.totalInputTokens += usage.inputTokens;
    this.totalOutputTokens += usage.outputTokens;
    this.totalCacheReadTokens += usage.cacheReadTokens ?? 0;
    const created = usage.cacheCreationTokens ?? 0;
    if (opts.ttl === '1h') {
      this.totalCacheCreationTokens1h += created;
    } else {
      this.totalCacheCreationTokens5m += created;
    }
  }

  /**
   * Cache-aware cost estimate (USD). Subscription auth callers should
   * generally bypass this via the `check()` short-circuit, but the figure
   * is still computable for diagnostic purposes.
   *
   * Anthropic returns three NON-OVERLAPPING input buckets per response:
   *   input_tokens                 = fresh, billed at base in-rate
   *   cache_read_input_tokens      = cache hit, billed at base * 0.10
   *   cache_creation_input_tokens  = cache write, billed at base * (1.25 for 5m, 2.0 for 1h)
   * They do NOT overlap; do NOT subtract from inputTokens. SDK doc:
   *   node_modules/@anthropic-ai/sdk/resources/messages/messages.d.ts:649-650
   *   "Total input tokens in a request is the **summation** of `input_tokens`,
   *    `cache_creation_input_tokens`, and `cache_read_input_tokens`."
   */
  estimatedUsd(): number {
    const rate = lookupProfile(this.model); // cumulative gate — lookupProfile emits one-time warn for unknown models
    const baseIn = rate.inUsdPerMtok;
    const baseOut = rate.outUsdPerMtok;
    const inputCostUsd =
      (this.totalInputTokens * baseIn +
        this.totalCacheReadTokens * baseIn * CACHE_READ_MULTIPLIER +
        this.totalCacheCreationTokens5m * baseIn * CACHE_WRITE_MULTIPLIER['5m'] +
        this.totalCacheCreationTokens1h * baseIn * CACHE_WRITE_MULTIPLIER['1h']) /
      1_000_000;
    const outputCostUsd = (this.totalOutputTokens * baseOut) / 1_000_000;
    return inputCostUsd + outputCostUsd;
  }

  async check(): Promise<BudgetCheckResult> {
    if (this.isSubscription) return { halt: false };
    if (this.estimatedUsd() >= this.maxUsd) {
      return { halt: true, reason: 'budget' };
    }
    return { halt: false };
  }
}
