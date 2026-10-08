import { afterEach, describe, expect, test, vi } from 'vitest';
import type { RemoteClusterConfig } from '@orbital/core';
import { ClustersService } from './clusters.service.js';

afterEach(() => vi.useRealTimers());

const remote: RemoteClusterConfig = {
  name: 'remote-b', displayName: 'remote-b', server: 'https://192.0.2.10:6443', credentialsDir: '/etc/orbital-clusters/creds/remote-b',
  namespaces: ['orbital-evals'], scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3600000,
};
const local = { id: 'local' as const, displayName: 'local', kind: 'in-cluster' as const, namespaces: [] };
const store = {
  investigationHealthFor: () => ({ failing: false, degraded: false, mode: 'ticks' }),
  setupFor: () => ({ state: 'nothing_found' }),
};
const reachable = [{ id: 'remote-b', state: 'reachable', consecutiveFailures: 0 }];

function service(source: () => Promise<unknown>, opts?: { ttlMs?: number; now?: () => number }) {
  return new ClustersService({ local, remote: [remote] }, store as never, source, opts);
}

describe('GET /api/clusters is unauthenticated: the orchestrator is asked at most once per TTL, single flight', () => {
  test('calls within the TTL share one orchestrator request and still answer', async () => {
    let t = 1_000;
    const source = vi.fn(async () => reachable);
    const svc = service(source, { ttlMs: 5000, now: () => t });
    const first = await svc.summaries();
    t += 4_999;
    const second = await svc.summaries();
    expect(source).toHaveBeenCalledTimes(1);
    expect(second.map((c) => [c.id, c.state])).toEqual([['local', 'local'], ['remote-b', 'reachable']]);
    expect(second).toEqual(first);
  });

  test('after the TTL the orchestrator is asked again', async () => {
    let t = 1_000;
    const source = vi.fn(async () => reachable);
    const svc = service(source, { ttlMs: 5000, now: () => t });
    await svc.summaries();
    t += 5_000;
    await svc.summaries();
    expect(source).toHaveBeenCalledTimes(2);
  });

  test('concurrent requests join the request in flight (single flight)', async () => {
    let release!: (v: unknown) => void;
    const source = vi.fn(() => new Promise<unknown>((resolve) => { release = resolve; }));
    const svc = service(source, { ttlMs: 5000, now: () => 1_000 });
    const calls = Array.from({ length: 10 }, () => svc.summaries());
    await Promise.resolve();
    expect(source).toHaveBeenCalledTimes(1);
    release(reachable);
    const all = await Promise.all(calls);
    expect(all.every((r) => r[1]!.state === 'reachable')).toBe(true);
    expect(source).toHaveBeenCalledTimes(1);
  });

  test('a failed ask is cached for the TTL too, so a dead orchestrator is not hammered, and the next ask after it recovers', async () => {
    let t = 1_000;
    const source = vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9091')).mockResolvedValue(reachable);
    const svc = service(source, { ttlMs: 5000, now: () => t });
    const a = await svc.summaries();
    expect(a[1]!.state).toBe('unknown');
    t += 1_000;
    await svc.summaries();
    expect(source).toHaveBeenCalledTimes(1);
    t += 4_000;
    expect((await svc.summaries())[1]!.state).toBe('reachable');
    expect(source).toHaveBeenCalledTimes(2);
  });

  test('the default TTL is 5 s on the real clock', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-08T10:00:00Z') });
    const source = vi.fn(async () => reachable);
    const svc = new ClustersService({ local, remote: [remote] }, store as never, source);
    await svc.summaries();
    await svc.summaries();
    expect(source).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-10-08T10:00:05.001Z'));
    await svc.summaries();
    expect(source).toHaveBeenCalledTimes(2);
  });

  test('investigations and setup are read from the store on every call, only the orchestrator ask is cached', async () => {
    const setupFor = vi.fn(() => ({ state: 'nothing_found' }));
    const svc = new ClustersService({ local, remote: [remote] }, { ...store, setupFor } as never, vi.fn(async () => reachable), { ttlMs: 5000, now: () => 1 });
    await svc.summaries();
    await svc.summaries();
    expect(setupFor).toHaveBeenCalledTimes(4); // 2 clusters x 2 calls
  });
});
