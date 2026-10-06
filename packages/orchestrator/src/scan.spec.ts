import { describe, test, expect, vi } from 'vitest';
import { DailyBudget, InputGate } from '@orbital/core';
import { ScanService } from './scan.js';
import type { RunConfig, RunResult } from './run.js';

const result = { inconclusive: [] } as unknown as RunResult;
const cfg = (orbit: string) => ({ orbit: { kind: orbit } }) as unknown as RunConfig;

function setup(over: Partial<ConstructorParameters<typeof ScanService>[0]> = {}) {
  let clock = 1_000_000;
  const release: Array<() => void> = [];
  const run = vi.fn((_c: RunConfig) => new Promise<RunResult>((resolve) => release.push(() => resolve(result))));
  const service = new ScanService({
    targets: [
      { orbit: 'workloads', config: cfg('workloads') },
      { orbit: 'network', config: cfg('network') },
      { orbit: 'identity', config: cfg('identity') },
    ],
    cooldownMs: 60_000,
    now: () => clock,
    run,
    ...over,
  });
  return { service, run, release, advance: (ms: number) => (clock += ms) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ScanService', () => {
  test('scans every orbit when none is named, and reports it as running until they finish', async () => {
    const { service, run, release } = setup();
    expect(service.request()).toEqual({ accepted: true, orbits: ['workloads', 'network', 'identity'] });
    expect(run).toHaveBeenCalledTimes(3);
    expect(service.status().running).toBe(true);
    release.forEach((r) => r());
    await flush();
    expect(service.status().running).toBe(false);
    expect(service.status().finishedAt).not.toBeNull();
  });

  test('counts the investigations that could not run, so a scan over a dead model is not reported as clean', async () => {
    const failing = {
      inconclusive: [
        { investigationKind: 'a', verdictId: 'v1', reason: 'error' },
        { investigationKind: 'b', verdictId: 'v2', reason: 'error' },
      ],
    } as unknown as RunResult;
    const { service } = setup({ run: vi.fn(async () => failing) });
    service.request(['network']);
    await flush();
    expect(service.status().running).toBe(false);
    expect(service.status().investigationsFailed).toBe(2);
  });

  test('scans only the orbits asked for', () => {
    const { service, run } = setup();
    const r = service.request(['network']);
    expect(r).toEqual({ accepted: true, orbits: ['network'] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('refuses an unknown orbit and starts nothing', () => {
    const { service, run } = setup();
    const r = service.request(['workloads', 'nope']);
    expect(r).toMatchObject({ accepted: false, reason: 'unknown-orbit' });
    expect(run).not.toHaveBeenCalled();
  });

  test('refuses a second scan while one is running', () => {
    const { service } = setup();
    service.request();
    expect(service.request(['network'])).toMatchObject({ accepted: false, reason: 'busy' });
  });

  test('enforces a cooldown after a scan so the button cannot be hammered', async () => {
    const { service, release, advance } = setup();
    service.request(['network']);
    release.forEach((r) => r());
    await flush();
    expect(service.request(['network'])).toMatchObject({ accepted: false, reason: 'cooldown' });
    advance(61_000);
    expect(service.request(['network'])).toMatchObject({ accepted: true });
  });

  test('refuses to scan once the daily spend cap is reached, and says why', () => {
    const dailyBudget = new DailyBudget({ maxUsd: 1 });
    dailyBudget.record(2);
    const { service, run } = setup({ dailyBudget });
    const r = service.request();
    expect(r).toMatchObject({ accepted: false, reason: 'daily-cap' });
    expect((r as { message: string }).message).toContain('00:00 UTC');
    expect(run).not.toHaveBeenCalled();
  });

  test('a scan bypasses the unchanged-input gate', () => {
    const inputGate = new InputGate({ maxAgeMs: 6 * 3_600_000 });
    const { service, run } = setup({ inputGate });
    service.request(['network']);
    const passed = run.mock.calls[0][0].inputGate!;
    // Same input twice would normally be skipped on the second sight.
    expect(passed.unchanged('k', { a: 1 })).toBe(false);
    passed.commit('k');
    expect(passed.unchanged('k', { a: 1 })).toBe(false);
  });

  test('a scan that throws still ends: the service is not left stuck as running', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const run = vi.fn(() => Promise.reject(new Error('boom')));
    const { service } = setup({ run });
    service.request(['network']);
    await flush();
    expect(service.status().running).toBe(false);
    expect(service.status().error).toBeDefined();
  });
});
