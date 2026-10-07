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

describe('ScanService cost reporting', () => {
  test('reports the scan estimated cost, today spend and the daily cap, and logs one summary line', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dailyBudget = new DailyBudget({ maxUsd: 5 });
    const costs = [0.01, 0.02];
    const run = vi.fn(async (_c: RunConfig) => {
      const totalCostUsd = costs.shift() ?? 0;
      dailyBudget.record(totalCostUsd);
      return { inconclusive: [], totalCostUsd } as unknown as RunResult;
    });
    const { service } = setup({ run, dailyBudget, dailyCapUsd: 5 });
    service.request(['workloads', 'network']);
    await vi.waitFor(() => expect(service.status().running).toBe(false));
    expect(service.status()).toMatchObject({ estimatedUsd: 0.03, dailyCapUsd: 5 });
    expect(service.status().spentTodayUsd).toBeCloseTo(0.03, 6);
    expect(log).toHaveBeenCalledWith('[scan] finished: est. cost $0.0300, today $0.03 of $5 cap');
  });

  test('reports a null cap when none is configured', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { service } = setup({ run: vi.fn(async () => ({ inconclusive: [], totalCostUsd: 0.5 }) as unknown as RunResult) });
    service.request(['network']);
    await vi.waitFor(() => expect(service.status().running).toBe(false));
    expect(service.status()).toMatchObject({ estimatedUsd: 0.5, dailyCapUsd: null });
  });
});

describe('ScanService with remote clusters (ADR 0013)', () => {
  const remoteCfg = (orbit: string) => ({ orbit: { kind: orbit }, cluster: { id: 'remote-b' } }) as unknown as RunConfig;
  const mk = () => setup({
    targets: [
      { orbit: 'workloads', config: cfg('workloads') },
      { orbit: 'network', config: cfg('network') },
      { orbit: 'workloads', cluster: 'remote-b', config: remoteCfg('workloads') },
      { orbit: 'network', cluster: 'remote-b', config: remoteCfg('network') },
    ],
  });

  test('the default request still scans only the local cluster', () => {
    const { service, run } = mk();
    expect(service.request(['workloads'])).toEqual({ accepted: true, orbits: ['workloads'] });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].cluster).toBeUndefined();
  });

  test('a request with no orbits scans every local orbit and no remote one', () => {
    const { service, run } = mk();
    expect(service.request()).toEqual({ accepted: true, orbits: ['workloads', 'network'] });
    expect(run.mock.calls.map((c) => c[0].cluster)).toEqual([undefined, undefined]);
  });

  test('naming a cluster scans only that cluster, only the orbits asked for', () => {
    const { service, run } = mk();
    expect(service.request(['workloads'], 'remote-b')).toEqual({ accepted: true, orbits: ['workloads'], cluster: 'remote-b' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].cluster).toEqual({ id: 'remote-b' });
  });

  test('naming a cluster without orbits scans every orbit of that cluster', () => {
    const { service, run } = mk();
    expect(service.request(undefined, 'remote-b')).toEqual({ accepted: true, orbits: ['workloads', 'network'], cluster: 'remote-b' });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.every((c) => c[0].cluster?.id === 'remote-b')).toBe(true);
  });

  test('an unknown cluster, or an orbit the cluster has not got, is refused and starts nothing', () => {
    const { service, run } = mk();
    expect(service.request(['workloads'], 'nope')).toEqual({ accepted: false, reason: 'unknown-cluster', message: expect.any(String) });
    expect(service.request(['identity'], 'remote-b')).toMatchObject({ accepted: false, reason: 'unknown-orbit' });
    expect(run).not.toHaveBeenCalled();
    expect(service.status().running).toBe(false);
  });

  test('status names the cluster of the scan in flight', () => {
    const { service } = mk();
    service.request(['workloads'], 'remote-b');
    expect(service.status()).toMatchObject({ running: true, cluster: 'remote-b' });
  });

  test('the forced input gate is handed to a remote run (scoping happens inside the run)', () => {
    const inputGate = new InputGate({ maxAgeMs: 1000 });
    const { service, run } = mk();
    const withGate = setup({ inputGate, targets: [{ orbit: 'workloads', cluster: 'remote-b', config: remoteCfg('workloads') }] });
    withGate.service.request(['workloads'], 'remote-b');
    expect(withGate.run.mock.calls[0]![0].inputGate).toBeDefined();
    expect(service.status().running).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  // Changed test (Fable review SHOULD): the P3 test asserted "one scan at a time across clusters". A remote scan
  // takes minutes against a possibly tar-pitted remote, so it must not hold the slot of the local cluster.
  test('a scan of one cluster does not block a scan of another; the same cluster is still one at a time', () => {
    const { service, run } = mk();
    expect(service.request(['workloads'], 'remote-b')).toMatchObject({ accepted: true });
    expect(service.request(['network'], 'remote-b')).toMatchObject({ accepted: false, reason: 'busy' });
    expect(service.request(['workloads'])).toMatchObject({ accepted: true });
    expect(service.request(['network'])).toMatchObject({ accepted: false, reason: 'busy' });
    expect(run).toHaveBeenCalledTimes(2);
  });

  test('the cooldown is per cluster too', async () => {
    const { service, release, advance } = mk();
    service.request(['workloads'], 'remote-b');
    release.forEach((r) => r());
    await flush();
    expect(service.request(['workloads'], 'remote-b')).toMatchObject({ accepted: false, reason: 'cooldown' });
    expect(service.request(['workloads'])).toMatchObject({ accepted: true });
    advance(61_000);
    expect(service.request(['workloads'], 'remote-b')).toMatchObject({ accepted: true });
  });

  test('a remote scan checks the CLUSTER\'s own daily cap, not only the global one', () => {
    const exhausted = { exhausted: () => true } as unknown as RunConfig['dailyBudget'];
    const withCap = setup({
      dailyBudget: new DailyBudget({ maxUsd: 10 }),
      targets: [
        { orbit: 'workloads', config: cfg('workloads') },
        { orbit: 'workloads', cluster: 'remote-b', config: { ...remoteCfg('workloads'), dailyBudget: exhausted } as RunConfig },
      ],
    });
    expect(withCap.service.request(['workloads'], 'remote-b')).toMatchObject({ accepted: false, reason: 'daily-cap' });
    expect(withCap.run).not.toHaveBeenCalled();
    expect(withCap.service.request(['workloads'])).toMatchObject({ accepted: true }); // local keeps scanning
  });
});
