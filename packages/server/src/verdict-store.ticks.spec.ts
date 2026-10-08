import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, appendTickSummary, kubeDeniedCause, type TickSummary } from '@orbital/core';
import { VerdictStoreService, computeOrchestratorHealth, type VerdictStoreEvent } from './verdict-store.service.js';

function tick(orbit: TickSummary['orbit'], finishedAt: string, over: Partial<TickSummary> = {}): TickSummary {
  return {
    orbit, startedAt: finishedAt, finishedAt, namespace: 'apps', kinds: 4, attempted: 4, completed: 4, findings: 0,
    failed: [], kubeApi: 'ok', dailyCapReached: false, resourcesRead: { pods: 2 },
    ...over,
  };
}

describe('VerdictStoreService tick summaries', () => {
  let auditLogPath: string;
  let store: VerdictStoreService;

  beforeEach(() => {
    auditLogPath = path.join(os.tmpdir(), `orbital-verdict-store-ticks-${Date.now()}-${Math.random()}.jsonl`);
    store = new VerdictStoreService(auditLogPath, 50);
  });

  afterEach(() => {
    store.onModuleDestroy();
    vi.restoreAllMocks();
    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  });

  test('a tick entry is read back, and the newest tick per orbit wins', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendTickSummary(writer, tick('workloads', '2026-10-06T08:00:00.000Z'));
    await appendTickSummary(writer, tick('workloads', '2026-10-06T08:15:00.000Z', { findings: 1 }));
    await appendTickSummary(writer, tick('network', '2026-10-06T08:15:30.000Z'));
    await store.onModuleInit();
    expect(store.getTicks()).toHaveLength(3);
    const latest = store.latestTicks();
    expect(latest.map((t) => [t.orbit, t.finishedAt])).toEqual([
      ['workloads', '2026-10-06T08:15:00.000Z'], ['network', '2026-10-06T08:15:30.000Z'],
    ]);
  });

  test('a tick entry is proof of life: it updates lastEntryAt', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendTickSummary(writer, tick('workloads', '2026-10-06T08:00:00.000Z'));
    await store.onModuleInit();
    expect(store.getOrchestratorHealth(Date.parse('2026-10-06T08:01:00.000Z')).lastEntryAt).toBe('2026-10-06T08:00:00.000Z');
  });

  test('an invalid tick is skipped and logged, and emits no error event', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const writer = new JsonlAuditStore(auditLogPath);
    await writer.append({
      timestamp: '2026-10-06T08:00:00.000Z', actor: 'orbital-orchestrator', tool: 'orbital.tick', decision: 'log',
      args: { ...tick('workloads', '2026-10-06T08:00:00.000Z'), failed: [{ kind: 'k', reason: 'error', cause: 'user "x" cannot list pods' }] },
    });
    const events: VerdictStoreEvent[] = [];
    store.subscribe((e) => events.push(e));
    await store.onModuleInit();
    expect(store.getTicks()).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('skipping invalid tick summary seq=1'), 'ZodError');
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
  });

  test('getOrchestratorHealth() reports tick mode and includes the setup status', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    const finishedAt = new Date().toISOString();
    await appendTickSummary(writer, tick('workloads', finishedAt, {
      attempted: 4, completed: 0,
      failed: [0, 1, 2, 3].map((i) => ({ kind: `k-${i}`, reason: 'error' as const, cause: kubeDeniedCause('list_pods') })),
    }));
    await store.onModuleInit();
    const health = store.getOrchestratorHealth();
    expect(health.investigations).toMatchObject({ mode: 'ticks', failing: true });
    expect(health.setup?.state).toBe('rbac_denied');
  });

  test('without ticks the setup state is waiting_for_first_scan and health uses the fallback', async () => {
    await store.onModuleInit();
    const health = store.getOrchestratorHealth();
    expect(health.setup?.state).toBe('waiting_for_first_scan');
    expect(health.investigations?.mode).toBe('fallback');
  });

  test('an in-pod API-server check that says unreachable shows up as the kube_api_unreachable setup state', async () => {
    await store.onModuleInit();
    store.setApiServerSource(() => ({ state: 'unreachable', checkedAt: new Date().toISOString(), hint: 'h' }));
    expect(store.getOrchestratorHealth().setup?.state).toBe('kube_api_unreachable');
    store.setApiServerSource(() => ({ state: 'ok', checkedAt: new Date().toISOString(), hint: null }));
    expect(store.getOrchestratorHealth().setup?.state).toBe('waiting_for_first_scan');
  });

  test('a server restart re-reads the log and recovers the latest ticks (E13)', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendTickSummary(writer, tick('identity', '2026-10-06T08:00:00.000Z'));
    await store.onModuleInit();
    store.onModuleDestroy();
    const restarted = new VerdictStoreService(auditLogPath, 50);
    await restarted.onModuleInit();
    restarted.onModuleDestroy();
    expect(restarted.latestTicks().map((t) => t.orbit)).toEqual(['identity']);
  });
});

describe('computeOrchestratorHealth with tick summaries (DD9)', () => {
  const INTERVAL = 15 * 60_000;
  const THRESHOLD = INTERVAL + 4 * 120_000 + 90_000 + 120_000;
  const now = Date.parse('2026-10-06T12:00:00.000Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();

  test('degraded only when every orbit that has ticked is overdue', () => {
    const fresh = tick('workloads', ago(60_000));
    const stale = tick('network', ago(THRESHOLD + 1));
    expect(computeOrchestratorHealth(ago(60_000), INTERVAL, now, undefined, [fresh, stale]).degraded).toBe(false);
    expect(computeOrchestratorHealth(ago(THRESHOLD + 1), INTERVAL, now, undefined, [stale, tick('workloads', ago(THRESHOLD + 5))]).degraded).toBe(true);
  });

  test('a quiet cluster is not stale while ticks keep arriving, even though nothing else was written', () => {
    // The old rule (2.5 x interval since ANY entry) would call this degraded: the last entry is a tick 40 min old
    // only because the interval is 15 min and two ticks were missed; a tick 14 min old is healthy.
    const ticks = [tick('workloads', ago(14 * 60_000))];
    expect(computeOrchestratorHealth(ago(14 * 60_000), INTERVAL, now, undefined, ticks).degraded).toBe(false);
  });

  test('without ticks the previous 2.5x rule is unchanged', () => {
    expect(computeOrchestratorHealth(ago(10 * INTERVAL), INTERVAL, now, undefined, []).degraded).toBe(true);
    expect(computeOrchestratorHealth(null, INTERVAL, now, undefined, [])).toEqual({
      degraded: false, lastEntryAt: null, msSinceLastEntry: null, scheduleIntervalMs: INTERVAL,
    });
  });
});
