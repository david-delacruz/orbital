// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/context-gate.spec.ts
import { describe, it, expect } from 'vitest';
import type { Usage } from '@ai-craft/agent-llm';
import { ContextGate, CONTEXT_WARN_THRESHOLD, CONTEXT_CRITICAL_THRESHOLD } from './context-gate.js';

describe('ContextGate (mirrors BudgetGate accumulation, but for context-window %)', () => {
  it('percentFull() is accumulated input+output tokens divided by modelContext', () => {
    const gate = new ContextGate({ modelContext: 1000 });
    const usage: Usage = { inputTokens: 100, outputTokens: 50 };
    gate.recordUsage(usage);
    expect(gate.percentFull()).toBeCloseTo(0.15, 10);
  });

  it('accumulates cache read + cache creation tokens into percentFull too', () => {
    const gate = new ContextGate({ modelContext: 1000 });
    gate.recordUsage({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 200,
      cacheCreationTokens: 100,
    });
    expect(gate.percentFull()).toBeCloseTo(0.3, 10);
  });

  it('accumulates across multiple recordUsage calls (running total, like BudgetGate)', () => {
    const gate = new ContextGate({ modelContext: 1000 });
    gate.recordUsage({ inputTokens: 100, outputTokens: 0 });
    gate.recordUsage({ inputTokens: 50, outputTokens: 50 });
    expect(gate.percentFull()).toBeCloseTo(0.2, 10);
  });

  it('defaults modelContext to 200_000 (tokentracker\'s own default) when not specified', () => {
    const gate = new ContextGate();
    gate.recordUsage({ inputTokens: 20_000, outputTokens: 0 });
    expect(gate.percentFull()).toBeCloseTo(0.1, 10);
  });

  it('transitions continue -> compact -> halt at exactly the imported 0.70/0.90 thresholds on a rising token stream', () => {
    const gate = new ContextGate({ modelContext: 1000 });

    gate.recordUsage({ inputTokens: 690, outputTokens: 0 });
    expect(gate.percentFull()).toBeCloseTo(0.69, 10);
    expect(gate.check()).toEqual({ action: 'continue' });

    gate.recordUsage({ inputTokens: 10, outputTokens: 0 });
    expect(gate.percentFull()).toBeCloseTo(CONTEXT_WARN_THRESHOLD, 10);
    expect(gate.check()).toEqual({ action: 'compact' });

    gate.recordUsage({ inputTokens: 190, outputTokens: 0 });
    expect(gate.percentFull()).toBeCloseTo(0.89, 10);
    expect(gate.check()).toEqual({ action: 'compact' });

    gate.recordUsage({ inputTokens: 10, outputTokens: 0 });
    expect(gate.percentFull()).toBeCloseTo(CONTEXT_CRITICAL_THRESHOLD, 10);
    expect(gate.check()).toEqual({ action: 'halt' });
  });
});
