import { describe, test, expect, vi } from 'vitest';
import { CompositeDailyBudget, scopeInputGate } from './cluster-scope.js';
import { DailyBudget, InputGate } from './cost-guards.js';

describe('scopeInputGate', () => {
  test("the local scope ('') is the gate itself, so persisted local keys are untouched", () => {
    const gate = new InputGate({ maxAgeMs: 3_600_000 });
    expect(scopeInputGate(gate, '')).toBe(gate);
  });

  test('a remote scope prefixes every key and forwards the force flag', () => {
    const gate = { unchanged: vi.fn(() => false), commit: vi.fn(), discard: vi.fn() };
    const view = scopeInputGate(gate, 'b/ns');
    view.unchanged('k', { a: 1 });
    view.unchanged('k', { a: 1 }, true);
    view.commit('k');
    view.discard('k');
    expect(gate.unchanged).toHaveBeenNthCalledWith(1, 'b/ns/k', { a: 1 }, undefined);
    expect(gate.unchanged).toHaveBeenNthCalledWith(2, 'b/ns/k', { a: 1 }, true);
    expect(gate.commit).toHaveBeenCalledWith('b/ns/k');
    expect(gate.discard).toHaveBeenCalledWith('b/ns/k');
  });

  test('a local view and a remote view of one real gate never cross-skip', () => {
    const gate = new InputGate({ maxAgeMs: 3_600_000 });
    const remote = scopeInputGate(gate, 'b/ns');
    const data = { pods: ['same'] };
    expect(gate.unchanged('k', data)).toBe(false);
    gate.commit('k');
    expect(gate.unchanged('k', data)).toBe(true);
    expect(remote.unchanged('k', data)).toBe(false); // the remote cluster has not been handled yet
    remote.commit('k');
    expect(remote.unchanged('k', data)).toBe(true);
    const other = scopeInputGate(gate, 'c/ns');
    expect(other.unchanged('k', data)).toBe(false);
  });
});

describe('CompositeDailyBudget', () => {
  const day = () => Date.UTC(2026, 9, 8, 12);
  const make = (globalUsd: number | undefined, clusterUsd: number) => {
    const global = new DailyBudget({ maxUsd: globalUsd, now: day });
    const cluster = new DailyBudget({ maxUsd: clusterUsd, now: day });
    return { global, cluster, composite: new CompositeDailyBudget(global, cluster) };
  };

  test('is exhausted when either cap is reached', () => {
    const a = make(10, 1);
    a.cluster.record(1);
    expect(a.composite.exhausted()).toBe(true);
    expect(a.global.exhausted()).toBe(false);
    const b = make(1, 10);
    b.global.record(1);
    expect(b.composite.exhausted()).toBe(true);
    expect(make(10, 10).composite.exhausted()).toBe(false);
  });

  test('records spend against both caps and reports the cluster spend', () => {
    const { global, cluster, composite } = make(10, 5);
    composite.record(0.5);
    composite.record(0.25);
    expect(global.spentToday()).toBeCloseTo(0.75);
    expect(cluster.spentToday()).toBeCloseTo(0.75);
    expect(composite.spentToday()).toBeCloseTo(0.75);
  });

  test('local spend does not consume a remote cluster cap', () => {
    const { global, cluster } = make(10, 1);
    global.record(5);
    expect(cluster.exhausted()).toBe(false);
  });

  test('announces the exhausted cap once per day, the global one first', () => {
    const g = make(1, 5);
    g.global.record(1);
    expect(g.composite.announceExhaustion()).toBe(true);
    expect(g.composite.announceExhaustion()).toBe(false);
    const c = make(10, 1);
    c.cluster.record(1);
    expect(c.composite.announceExhaustion()).toBe(true);
    expect(c.composite.announceExhaustion()).toBe(false);
  });
});
