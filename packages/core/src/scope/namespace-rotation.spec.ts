import { describe, expect, it } from 'vitest';
import { orderForRun, rotationKey, type RotationState } from './namespace-rotation.js';

describe('orderForRun', () => {
  it('puts never-visited namespaces first, ties broken by name', () => {
    expect(orderForRun(['b', 'a', 'c'], 'workloads', {})).toEqual(['a', 'b', 'c']);
  });

  it('orders by oldest last visit, never-visited first', () => {
    const state: RotationState = { 'workloads/a': 5, 'workloads/b': 1 };
    expect(orderForRun(['a', 'b', 'c'], 'workloads', state)).toEqual(['c', 'b', 'a']);
  });

  it('ignores other orbits and does not mutate its input', () => {
    const state: RotationState = { 'network/a': 9, 'workloads/b': 1 };
    const input = ['a', 'b'];
    expect(orderForRun(input, 'workloads', state)).toEqual(['a', 'b']);
    expect(input).toEqual(['a', 'b']);
  });

  it('de-duplicates namespaces', () => {
    expect(orderForRun(['a', 'a', 'b'], 'x', {})).toEqual(['a', 'b']);
  });

  it('builds keys as orbit/namespace', () => {
    expect(rotationKey('workloads', 'team-a')).toBe('workloads/team-a');
  });

  // PP5: with every namespace changed every tick, each tick bills the first K; all N are billed within ceil(N/K) ticks.
  it('PP5: every namespace is billed within ceil(N/K) ticks for N 1..60, K 1..12', () => {
    for (let n = 1; n <= 60; n++) {
      const all = Array.from({ length: n }, (_, i) => `ns-${String(i).padStart(2, '0')}`);
      for (let k = 1; k <= 12; k++) {
        const state: RotationState = {};
        const billed = new Set<string>();
        const ticks = Math.ceil(n / k);
        for (let t = 1; t <= ticks; t++) {
          for (const ns of orderForRun(all, 'workloads', state).slice(0, k)) {
            billed.add(ns);
            state[rotationKey('workloads', ns)] = t;
          }
        }
        expect(billed.size, `N=${n} K=${k}`).toBe(n);
      }
    }
  });
});
