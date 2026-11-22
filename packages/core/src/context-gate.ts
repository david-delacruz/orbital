// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/context-gate.ts
// CONTEXT_WARN_THRESHOLD (0.70) and CONTEXT_CRITICAL_THRESHOLD (0.90) inlined below —
// originally imported from @ai-craft/tokentracker, not an allowed Orbital dependency.
// Exported (not just local) because context-gate.spec.ts also imports these two constants
// directly, separately from this file's own import — see step 15.
import type { Usage } from '@ai-craft/agent-llm';

export const CONTEXT_WARN_THRESHOLD = 0.70;
export const CONTEXT_CRITICAL_THRESHOLD = 0.90;

export interface ContextGateOpts {
  /**
   * Total context window size in tokens. Defaults to 200_000, matching
   * `@ai-craft/tokentracker`'s own `computeContextUsage` default.
   */
  modelContext?: number;
}

export interface ContextCheckResult {
  action: 'continue' | 'compact' | 'halt';
}

/** Matches `@ai-craft/tokentracker`'s `computeContextUsage` default `modelContext`. */
const DEFAULT_MODEL_CONTEXT = 200_000;

/**
 * Structural twin of {@link BudgetGate} (`./budget.ts`), but tracking
 * context-window percent-full instead of USD spend. `recordUsage()`
 * accumulates input/output/cache tokens; `check()` reacts at the shared
 * `@ai-craft/tokentracker` thresholds: `compact` at
 * {@link CONTEXT_WARN_THRESHOLD} (0.70), `halt` at
 * {@link CONTEXT_CRITICAL_THRESHOLD} (0.90).
 */
export class ContextGate {
  private totalInputTokens = 0;
  private totalOutputTokens = 0;
  private totalCacheReadTokens = 0;
  private totalCacheCreationTokens = 0;
  private readonly modelContext: number;

  constructor(opts: ContextGateOpts = {}) {
    this.modelContext = opts.modelContext ?? DEFAULT_MODEL_CONTEXT;
  }

  /** Record a usage event. Mirrors {@link BudgetGate.recordUsage}'s accumulation. */
  recordUsage(usage: Usage): void {
    this.totalInputTokens += usage.inputTokens;
    this.totalOutputTokens += usage.outputTokens;
    this.totalCacheReadTokens += usage.cacheReadTokens ?? 0;
    this.totalCacheCreationTokens += usage.cacheCreationTokens ?? 0;
  }

  /** Accumulated tokens across all buckets, divided by `modelContext`. */
  percentFull(): number {
    const total =
      this.totalInputTokens +
      this.totalOutputTokens +
      this.totalCacheReadTokens +
      this.totalCacheCreationTokens;
    return this.modelContext > 0 ? total / this.modelContext : 0;
  }

  check(): ContextCheckResult {
    const pct = this.percentFull();
    if (pct >= CONTEXT_CRITICAL_THRESHOLD) return { action: 'halt' };
    if (pct >= CONTEXT_WARN_THRESHOLD) return { action: 'compact' };
    return { action: 'continue' };
  }
}
