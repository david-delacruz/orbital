import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DailyBudget, InputGate, fingerprintInput } from './cost-guards.js';

const HOUR = 3_600_000;

describe('fingerprintInput', () => {
  test('is the same for the same data however the keys and arrays are ordered', () => {
    expect(fingerprintInput({ a: 1, b: [3, 1, 2] })).toBe(fingerprintInput({ b: [2, 3, 1], a: 1 }));
  });

  test('ignores values that change every poll without meaning anything changed', () => {
    const a = { pods: [{ name: 'p', startedAt: '2026-10-06T01:00:00Z', containerStatuses: [{ restartCount: 3 }] }], events: [{ reason: 'BackOff', count: 4, lastTimestamp: '2026-10-06T01:00:00Z' }] };
    const b = { pods: [{ name: 'p', startedAt: '2026-10-06T09:00:00Z', containerStatuses: [{ restartCount: 9 }] }], events: [{ reason: 'BackOff', count: 40, lastTimestamp: '2026-10-06T09:00:00Z' }] };
    expect(fingerprintInput(a)).toBe(fingerprintInput(b));
  });

  test('still notices a pod that starts restarting, and a new event', () => {
    const quiet = { pods: [{ name: 'p', containerStatuses: [{ restartCount: 0 }] }], events: [] };
    const restarted = { pods: [{ name: 'p', containerStatuses: [{ restartCount: 1 }] }], events: [] };
    const withEvent = { ...quiet, events: [{ reason: 'Unhealthy', message: 'probe failed' }] };
    expect(fingerprintInput(restarted)).not.toBe(fingerprintInput(quiet));
    expect(fingerprintInput(withEvent)).not.toBe(fingerprintInput(quiet));
  });

  test('notices a real change: a new pod, a changed image, a phase change', () => {
    const base = { pods: [{ name: 'p', image: 'a:1', phase: 'Running' }] };
    expect(fingerprintInput({ pods: [{ name: 'p', image: 'a:2', phase: 'Running' }] })).not.toBe(fingerprintInput(base));
    expect(fingerprintInput({ pods: [{ name: 'p', image: 'a:1', phase: 'Pending' }] })).not.toBe(fingerprintInput(base));
    expect(fingerprintInput({ pods: [...base.pods, { name: 'q' }] })).not.toBe(fingerprintInput(base));
  });
});

describe('InputGate', () => {
  let clock = 0;
  const now = () => clock;
  beforeEach(() => {
    clock = 1_000_000;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  const data = { pods: [{ name: 'p', phase: 'Running' }] };

  test('the first sight of an input is never skipped', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    expect(gate.unchanged('k', data)).toBe(false);
  });

  test('after a successful run, the same input is skipped', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    expect(gate.unchanged('k', data)).toBe(false);
    gate.commit('k');
    clock += 15 * 60_000;
    expect(gate.unchanged('k', data)).toBe(true);
  });

  test('a FAILED run is never remembered, so an outage is retried every tick instead of being skipped', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    expect(gate.unchanged('k', data)).toBe(false);
    gate.discard('k'); // the model call threw
    clock += 15 * 60_000;
    expect(gate.unchanged('k', data)).toBe(false);
  });

  test('a skipped call leaves no stale pending hash for commit() to promote (a timed-out attempt that finished late)', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    const changed = { pods: [{ name: 'p', phase: 'Failed' }] };
    gate.unchanged('k', data);
    gate.commit('k');
    // A later attempt on changed input timed out and was discarded, but its orphaned promise reached the
    // gate afterwards and left its hash pending.
    gate.unchanged('k', changed);
    gate.discard('k');
    gate.unchanged('k', changed); // the orphan, late
    // Next tick the input is back to the committed one: skipped, and the run reports "finished".
    expect(gate.unchanged('k', data)).toBe(true);
    gate.commit('k');
    // The changed input was never evaluated, so it must not be treated as handled.
    expect(gate.unchanged('k', changed)).toBe(false);
  });

  test('a changed input runs again', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    gate.unchanged('k', data);
    gate.commit('k');
    expect(gate.unchanged('k', { pods: [{ name: 'p', phase: 'Failed' }] })).toBe(false);
  });

  test('an unchanged input is re-run once it is older than maxAge, so findings are refreshed', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    gate.unchanged('k', data);
    gate.commit('k');
    clock += 6 * HOUR + 1;
    expect(gate.unchanged('k', data)).toBe(false);
  });

  test('investigations are tracked independently', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    gate.unchanged('a', data);
    gate.commit('a');
    expect(gate.unchanged('b', data)).toBe(false);
    expect(gate.unchanged('a', data)).toBe(true);
  });

  test('forced(): a manual scan always calls the model, yet still moves the baseline so the next tick does not repeat it', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    gate.unchanged('k', data);
    gate.commit('k');
    expect(gate.unchanged('k', data)).toBe(true);

    const forced = gate.forced();
    expect(forced.unchanged('k', data)).toBe(false); // would have been skipped
    forced.commit('k');

    clock += 15 * 60_000;
    expect(gate.unchanged('k', data)).toBe(true); // the scan counts as the latest handled input
  });

  test('forced(): a failed manual scan does not poison the baseline either', () => {
    const gate = new InputGate({ maxAgeMs: 6 * HOUR, now });
    const forced = gate.forced();
    forced.unchanged('k', data);
    forced.discard('k');
    expect(gate.unchanged('k', data)).toBe(false);
  });

  test('maxAge 0 turns the gate off entirely', () => {
    const gate = new InputGate({ maxAgeMs: 0, now });
    gate.unchanged('k', data);
    gate.commit('k');
    expect(gate.unchanged('k', data)).toBe(false);
  });

  describe('persistence across restarts', () => {
    let file: string;
    beforeEach(() => {
      file = path.join(os.tmpdir(), `input-gate-${Math.random().toString(36).slice(2)}.json`);
    });
    afterEach(() => fs.rmSync(file, { force: true }));

    test('a restart does not re-pay for investigations whose input has not changed', () => {
      const first = new InputGate({ maxAgeMs: 6 * HOUR, now, statePath: file });
      first.unchanged('k', data);
      first.commit('k');

      const afterRestart = new InputGate({ maxAgeMs: 6 * HOUR, now, statePath: file });
      expect(afterRestart.unchanged('k', data)).toBe(true);
    });

    test('a corrupt or missing state file is ignored, never fatal', () => {
      fs.writeFileSync(file, '{not json');
      const gate = new InputGate({ maxAgeMs: 6 * HOUR, now, statePath: file });
      expect(gate.unchanged('k', data)).toBe(false);
    });

    test('an unwritable state path does not break the gate', () => {
      const gate = new InputGate({ maxAgeMs: 6 * HOUR, now, statePath: '/nonexistent-dir/x/state.json' });
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      gate.unchanged('k', data);
      expect(() => gate.commit('k')).not.toThrow();
      expect(gate.unchanged('k', data)).toBe(true); // still works in memory
    });
  });
});

describe('DailyBudget', () => {
  test('accumulates spend and reports exhaustion at the cap', () => {
    let t = Date.parse('2026-10-06T10:00:00Z');
    const b = new DailyBudget({ maxUsd: 2, now: () => t });
    expect(b.exhausted()).toBe(false);
    b.record(1.5);
    expect(b.exhausted()).toBe(false);
    b.record(0.5);
    expect(b.exhausted()).toBe(true);
    expect(b.spentToday()).toBeCloseTo(2);
    t += 1;
  });

  test('the budget resets at 00:00 UTC', () => {
    let t = Date.parse('2026-10-06T23:59:00Z');
    const b = new DailyBudget({ maxUsd: 1, now: () => t });
    b.record(5);
    expect(b.exhausted()).toBe(true);
    t = Date.parse('2026-10-07T00:00:01Z');
    expect(b.exhausted()).toBe(false);
    expect(b.spentToday()).toBe(0);
  });

  test('announces exhaustion only once per day, so the log is not flooded', () => {
    let t = Date.parse('2026-10-06T10:00:00Z');
    const b = new DailyBudget({ maxUsd: 1, now: () => t });
    b.record(2);
    expect(b.announceExhaustion()).toBe(true);
    expect(b.announceExhaustion()).toBe(false);
    t = Date.parse('2026-10-07T01:00:00Z');
    b.record(2);
    expect(b.announceExhaustion()).toBe(true);
  });

  test('no cap (undefined or 0) never exhausts', () => {
    const none = new DailyBudget({ maxUsd: undefined });
    none.record(1000);
    expect(none.exhausted()).toBe(false);
    const zero = new DailyBudget({ maxUsd: 0 });
    zero.record(1000);
    expect(zero.exhausted()).toBe(false);
  });
});

describe('DailyBudget persistence', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-budget-'));
    file = path.join(dir, 'daily-spend.json');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  const T = Date.parse('2026-10-08T10:00:00Z');

  test('a restart keeps the total of the day', () => {
    const first = new DailyBudget({ maxUsd: 5, now: () => T, statePath: file });
    first.record(3.03);
    const restarted = new DailyBudget({ maxUsd: 5, now: () => T + 60_000, statePath: file });
    expect(restarted.spentToday()).toBeCloseTo(3.03);
    restarted.record(0.4);
    expect(new DailyBudget({ maxUsd: 5, now: () => T, statePath: file }).spentToday()).toBeCloseTo(3.43);
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
  });

  test('a new UTC day starts at 0 even if the file holds yesterday total', () => {
    new DailyBudget({ now: () => T, statePath: file }).record(4);
    const nextDay = new DailyBudget({ now: () => Date.parse('2026-10-09T00:00:01Z'), statePath: file });
    expect(nextDay.spentToday()).toBe(0);
    nextDay.record(1);
    expect(new DailyBudget({ now: () => Date.parse('2026-10-09T05:00:00Z'), statePath: file }).spentToday()).toBeCloseTo(1);
  });

  test('a corrupt file starts at 0 and is logged once, never thrown', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fs.writeFileSync(file, '{not json');
    const b = new DailyBudget({ maxUsd: 1, now: () => T, statePath: file });
    expect(b.spentToday()).toBe(0);
    b.record(0.5);
    b.record(0.5);
    expect(b.exhausted()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(new DailyBudget({ now: () => T, statePath: file }).spentToday()).toBeCloseTo(1); // overwritten with valid state
  });

  test('a file with wrong-typed fields is treated as corrupt', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fs.writeFileSync(file, JSON.stringify({ version: 1, day: '2026-10-08', spent: 'lots' }));
    expect(new DailyBudget({ now: () => T, statePath: file }).spentToday()).toBe(0);
  });

  test('the cap still triggers after a reload', () => {
    new DailyBudget({ maxUsd: 3, now: () => T, statePath: file }).record(3.03);
    const restarted = new DailyBudget({ maxUsd: 3, now: () => T, statePath: file });
    expect(restarted.exhausted()).toBe(true);
  });

  test('an unwritable path never throws into the caller and spend still counts in memory', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const b = new DailyBudget({ maxUsd: 1, now: () => T, statePath: '/nonexistent-dir/x/daily.json' });
    expect(() => { b.record(0.6); b.record(0.6); }).not.toThrow();
    expect(b.exhausted()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
