import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, appendTickSummary, appendVerdict, kubeDeniedCause, type TickSummary } from '@orbital/core';
import { VerdictStoreService } from './verdict-store.service.js';

function tick(orbit: TickSummary['orbit'], finishedAt: string, over: Partial<TickSummary> = {}): TickSummary {
  return {
    orbit, startedAt: finishedAt, finishedAt, namespace: 'apps', kinds: 4, attempted: 4, completed: 4, findings: 0,
    failed: [], kubeApi: 'ok', dailyCapReached: false, resourcesRead: { pods: 2 },
    ...over,
  };
}

const failingRemoteTick = (orbit: TickSummary['orbit'], finishedAt: string) => tick(orbit, finishedAt, {
  cluster: 'remote-b', kubeApi: 'unreachable', attempted: 4, completed: 0, namespace: 'orbital-evals',
  failed: [0, 1, 2, 3].map((i) => ({ kind: `k-${i}`, reason: 'error' as const, cause: kubeDeniedCause('list_pods') })),
});

// ADR 0013 D17: a remote cluster's outage is that cluster's state, never the local cluster's. P3 starts writing
// remote ticks and remote Inconclusive records into the shared evidence log, so the local status must ignore them
// from that moment (the per-cluster presentation itself is the server phase's work).
describe('VerdictStoreService local status with remote cluster records in the log', () => {
  let auditLogPath: string;
  let store: VerdictStoreService;

  beforeEach(() => {
    auditLogPath = path.join(os.tmpdir(), `orbital-verdict-store-clusters-${Date.now()}-${Math.random()}.jsonl`);
    store = new VerdictStoreService(auditLogPath, 50);
  });
  afterEach(() => {
    store.onModuleDestroy();
    vi.restoreAllMocks();
    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  });

  test('remote ticks are not part of the local ticks, the latest ticks or the investigation health', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    const now = new Date();
    await appendTickSummary(writer, tick('workloads', new Date(now.getTime() - 60_000).toISOString()));
    await appendTickSummary(writer, failingRemoteTick('workloads', now.toISOString()));
    await store.onModuleInit();
    expect(store.getTicks().map((t) => t.cluster)).toEqual([undefined]);
    expect(store.latestTicks()).toHaveLength(1);
    const health = store.getOrchestratorHealth();
    expect(health.investigations).toMatchObject({ mode: 'ticks', failing: false, degraded: false, failedLastTick: 0 });
    expect(health.setup?.state).not.toBe('kube_api_unreachable');
  });

  test('a failing remote tick does not turn a healthy local status red even when it is the newest entry', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    const now = new Date();
    for (const orbit of ['workloads', 'network', 'identity', 'posture'] as const) {
      await appendTickSummary(writer, tick(orbit, new Date(now.getTime() - 30_000).toISOString()));
      await appendTickSummary(writer, failingRemoteTick(orbit, now.toISOString()));
    }
    await store.onModuleInit();
    const health = store.getOrchestratorHealth();
    expect(health.investigations?.failing).toBe(false);
    expect(health.setup?.state).toBe('nothing_found'); // healthy, nothing to report: the local picture
  });

  test('a remote cluster-reachability record is not a local failure record', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    const issuedAt = new Date().toISOString();
    await appendVerdict(writer, {
      id: 'VRD-inconclusive-remote-b-cluster-reachability-1', severity: 'LOW', confidence: 0, confidenceRationale: '',
      status: 'Inconclusive', issuedAt, title: 'Inconclusive: cluster-reachability',
      whatHappened: 'Investigation "cluster-reachability" did not complete: error (x).',
      timeline: [{ time: issuedAt, orbit: 'Orchestrator', summary: 'error', detail: 'd' }], evidence: [], checked: [],
      recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
      affectedAsset: { namespace: 'orbital-evals' }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
      relatedVerdicts: [], cluster: 'remote-b',
    });
    await store.onModuleInit();
    expect(store.getOrchestratorHealth().investigations).toMatchObject({ failedInWindow: 0, lastFailureAt: null, lastFindingAt: null });
    expect(store.list()).toHaveLength(1); // the record itself is still stored and listed (the UI filters by cluster)
  });

  test('an unstamped (local) tick and verdict behave exactly as before', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendTickSummary(writer, tick('workloads', new Date().toISOString(), {
      attempted: 4, completed: 0,
      failed: [0, 1, 2, 3].map((i) => ({ kind: `k-${i}`, reason: 'error' as const, cause: kubeDeniedCause('list_pods') })),
    }));
    await store.onModuleInit();
    expect(store.getOrchestratorHealth().investigations).toMatchObject({ mode: 'ticks', failing: true });
  });

  test('per-cluster investigation health and setup read that cluster\'s ticks and records only', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    const now = new Date();
    for (const orbit of ['workloads', 'network', 'identity', 'posture'] as const) {
      await appendTickSummary(writer, tick(orbit, now.toISOString()));
      await appendTickSummary(writer, failingRemoteTick(orbit, now.toISOString()));
    }
    await store.onModuleInit();
    expect(store.investigationHealthFor('local')).toMatchObject({ mode: 'ticks', failing: false, attempted: 16, failedLastTick: 0 });
    expect(store.investigationHealthFor('remote-b')).toMatchObject({ mode: 'ticks', failing: true, attempted: 16, failedLastTick: 16 });
    expect(store.investigationHealthFor('remote-zzz')).toMatchObject({ mode: 'fallback', failing: false, attempted: null });
    expect(store.setupFor('remote-b', { namespace: 'orbital-evals' }).state).toBe('kube_api_unreachable');
    expect(store.setupFor('local', { namespace: 'apps' }).state).toBe('nothing_found');
    expect(store.setupFor('remote-zzz', { namespace: null }).state).toBe('waiting_for_first_scan');
  });

  test('remote ticks are cleared with the local ones when the log rotates', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendTickSummary(writer, failingRemoteTick('workloads', new Date().toISOString()));
    await store.onModuleInit();
    expect(store.investigationHealthFor('remote-b').mode).toBe('ticks');
    fs.rmSync(auditLogPath);
    await appendTickSummary(new JsonlAuditStore(auditLogPath), tick('workloads', new Date().toISOString()));
    await store.onModuleInit();
    expect(store.investigationHealthFor('remote-b').mode).toBe('fallback');
  });

  test('Fable review MUST 3: a remote Workloads finding never turns the local Workloads ring, in the poll cache or the SSE event', async () => {
    await store.onModuleInit();
    const events: Array<{ type: string; status?: { orbitName: string; status: string; findingSummary: string } }> = [];
    store.subscribe((e) => events.push(e as (typeof events)[number]));
    const issuedAt = new Date().toISOString();
    await appendVerdict(new JsonlAuditStore(auditLogPath), {
      id: 'VRD-R-1', severity: 'HIGH', confidence: 0.9, confidenceRationale: '', status: 'Open', issuedAt,
      title: 'remote privileged pod', whatHappened: 'x',
      timeline: [{ time: issuedAt, orbit: 'Workloads', summary: 's', detail: 'd' }], evidence: [], checked: [],
      recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
      affectedAsset: { namespace: 'orbital-evals' }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
      relatedVerdicts: [], cluster: 'remote-b',
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(store.list().map((v) => v.id)).toEqual(['VRD-R-1']);
    expect(store.currentOrbitStatus('Workloads')).toEqual({ orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' });
    for (const e of events.filter((x) => x.type === 'orbit-status')) expect(e.status).toMatchObject({ status: 'clear' });
  });
});
