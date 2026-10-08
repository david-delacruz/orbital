import type { DailyBudget, InputGate } from './cost-guards.js';

type GateView = Pick<InputGate, 'unchanged' | 'commit' | 'discard'>;
type BudgetView = Pick<DailyBudget, 'exhausted' | 'announceExhaustion' | 'record' | 'spentToday'>;

/** Prefixes every input-gate key with `scope` (ADR 0013 D13), so the same data in two clusters is never mistaken
 *  for "already handled". `''` is the local cluster: it returns the gate itself, so the persisted local state
 *  (/data/input-gate.json) keeps its keys. The force flag of a scan is forwarded. */
export function scopeInputGate(gate: GateView, scope: string): GateView {
  if (scope === '') return gate;
  const key = (kind: string): string => `${scope}/${kind}`;
  return {
    unchanged: (kind, data, force) => gate.unchanged(key(kind), data, force),
    commit: (kind) => gate.commit(key(kind)),
    discard: (kind) => gate.discard(key(kind)),
  };
}

/** A remote cluster's daily cap inside the global one (ADR 0013 D12): exhausted when either is reached, and
 *  every recorded run counts against both. Remote spend can therefore never push the global total past its
 *  cap, and the chart/startup rule (sum of remote caps below the global cap) keeps a reserve for the local cluster. */
export class CompositeDailyBudget implements BudgetView {
  constructor(private readonly global: BudgetView, private readonly cluster: BudgetView) {}

  exhausted(): boolean {
    return this.global.exhausted() || this.cluster.exhausted();
  }

  record(usd: number): void {
    this.global.record(usd);
    this.cluster.record(usd);
  }

  spentToday(): number {
    return this.cluster.spentToday();
  }

  announceExhaustion(): boolean {
    return this.global.exhausted() ? this.global.announceExhaustion() : this.cluster.announceExhaustion();
  }
}
