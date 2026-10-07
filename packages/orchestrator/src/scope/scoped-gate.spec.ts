import { describe, expect, test, vi } from 'vitest';
import { InputGate } from '@orbital/core';
import { scopedGate } from './scoped-gate.js';

describe('scopedGate', () => {
  test('prefixes the namespace on unchanged, commit and discard, forwarding every argument', () => {
    const gate = { unchanged: vi.fn(() => false), commit: vi.fn(), discard: vi.fn() };
    const scoped = scopedGate(gate, 'team-a');
    expect(scoped).toBeDefined();
    scoped!.unchanged('k', { a: 1 });
    scoped!.unchanged('k', { a: 1 }, true);
    scoped!.commit('k');
    scoped!.discard('k');
    expect(gate.unchanged).toHaveBeenNthCalledWith(1, 'team-a/k', { a: 1 }, undefined);
    expect(gate.unchanged).toHaveBeenNthCalledWith(2, 'team-a/k', { a: 1 }, true);
    expect(gate.commit).toHaveBeenCalledWith('team-a/k');
    expect(gate.discard).toHaveBeenCalledWith('team-a/k');
  });

  test('no gate stays no gate', () => {
    expect(scopedGate(undefined, 'x')).toBeUndefined();
  });

  test('the same data is not reported unchanged for another namespace after one commits', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const real = new InputGate({ maxAgeMs: 3_600_000 });
    const a = scopedGate(real, 'team-a')!;
    const b = scopedGate(real, 'team-b')!;
    const data = { pods: ['web'] };
    expect(a.unchanged('crash-loop', data)).toBe(false);
    a.commit('crash-loop');
    expect(a.unchanged('crash-loop', data)).toBe(true);
    expect(b.unchanged('crash-loop', data)).toBe(false);
    vi.restoreAllMocks();
  });
});
