import { describe, expect, it } from 'vitest';
import { effectiveMaxUsdPerRun } from './run-cap.js';

describe('effectiveMaxUsdPerRun', () => {
  it('legacy (not multi) returns maxUsdPerRun unchanged, including undefined and 0', () => {
    for (const maxUsdPerRun of [undefined, 0, 5]) {
      expect(effectiveMaxUsdPerRun({ maxUsdPerRun, maxUsdPerDay: 5, dailyCapMinTicks: 4, orbitCount: 4, multi: false })).toBe(maxUsdPerRun);
    }
  });

  it('multi clamps to the per-tick share of the daily cap', () => {
    expect(effectiveMaxUsdPerRun({ maxUsdPerRun: 5, maxUsdPerDay: 5, dailyCapMinTicks: 4, orbitCount: 4, multi: true })).toBe(0.3125);
  });

  it('multi keeps a lower maxUsdPerRun', () => {
    expect(effectiveMaxUsdPerRun({ maxUsdPerRun: 0.1, maxUsdPerDay: 5, dailyCapMinTicks: 4, orbitCount: 4, multi: true })).toBe(0.1);
  });

  it('multi with no daily cap returns maxUsdPerRun', () => {
    expect(effectiveMaxUsdPerRun({ maxUsdPerRun: 5, maxUsdPerDay: 0, dailyCapMinTicks: 4, orbitCount: 4, multi: true })).toBe(5);
    expect(effectiveMaxUsdPerRun({ maxUsdPerRun: 5, dailyCapMinTicks: 4, orbitCount: 4, multi: true })).toBe(5);
  });

  it('multi with an undefined or 0 maxUsdPerRun uses the share', () => {
    expect(effectiveMaxUsdPerRun({ maxUsdPerRun: undefined, maxUsdPerDay: 8, dailyCapMinTicks: 4, orbitCount: 4, multi: true })).toBe(0.5);
    expect(effectiveMaxUsdPerRun({ maxUsdPerRun: 0, maxUsdPerDay: 8, dailyCapMinTicks: 4, orbitCount: 4, multi: true })).toBe(0.5);
  });

  it('dailyCapMinTicks 0 is treated as 1', () => {
    expect(effectiveMaxUsdPerRun({ maxUsdPerRun: 5, maxUsdPerDay: 8, dailyCapMinTicks: 0, orbitCount: 4, multi: true })).toBe(2);
  });

  it('PP4: orbitCount x effective cap never exceeds maxUsdPerDay / dailyCapMinTicks', () => {
    for (const maxUsdPerRun of [undefined, 0.05, 1, 5, 50]) {
      for (const maxUsdPerDay of [0.5, 1, 5, 20, 100]) {
        for (const dailyCapMinTicks of [0, 1, 2, 4, 12]) {
          const eff = effectiveMaxUsdPerRun({ maxUsdPerRun, maxUsdPerDay, dailyCapMinTicks, orbitCount: 4, multi: true });
          expect(eff).toBeDefined();
          expect(4 * (eff as number)).toBeLessThanOrEqual(maxUsdPerDay / Math.max(1, dailyCapMinTicks) + 1e-9);
        }
      }
    }
  });
});
