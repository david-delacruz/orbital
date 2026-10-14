import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { HealthController } from './health.controller.js';
import { deriveSetupStatus } from '../status/setup-status.js';
import { VerdictStoreService, type OrchestratorHealth, type ChainIntegrity } from '../verdict-store.service.js';
import { ApiServerCheckService } from './api-server-check.service.js';
import { ClustersService } from '../cluster/clusters.service.js';
import type { ApiServerStatus } from '@orbital/core';

describe('HealthController', () => {
  let app: INestApplication;
  let apiStatus: ApiServerStatus;
  let fakeStore: {
    getOrchestratorHealth: () => OrchestratorHealth;
    getSkippedEntryCount: () => number;
    getLastSkipAt: () => string | null;
    getChainIntegrity: () => ChainIntegrity | null;
  };

  beforeEach(async () => {
    apiStatus = { state: 'pending', checkedAt: null, hint: null };
    fakeStore = {
      getOrchestratorHealth: () => ({
        degraded: false, lastEntryAt: '2026-09-10T00:00:00.000Z', msSinceLastEntry: 1000, scheduleIntervalMs: 60_000,
      }),
      getSkippedEntryCount: () => 0,
      getLastSkipAt: () => null,
      getChainIntegrity: () => null,
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: VerdictStoreService, useValue: fakeStore },
        { provide: ApiServerCheckService, useValue: { status: () => apiStatus } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  test('GET /health includes the setup status and stays 200 when investigations are failing', async () => {
    const setup = deriveSetupStatus({ verdicts: [], ticks: [], nowMs: Date.now(), scheduleIntervalMs: 60_000, namespace: 'apps' });
    fakeStore.getOrchestratorHealth = () => ({
      degraded: false, lastEntryAt: null, msSinceLastEntry: null, scheduleIntervalMs: 60_000,
      setup: { ...setup, state: 'investigations_failing' },
    });
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.setup.state).toBe('investigations_failing');
  });

  test('GET /health carries the apiServer field and stays 200 whatever its state', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.body.apiServer).toEqual({ state: 'pending', checkedAt: null, hint: null });
    apiStatus = { state: 'unreachable', checkedAt: '2026-10-08T00:00:00.000Z', hint: 'fix network.apiServer.cidrs' };
    const bad = await request(app.getHttpServer()).get('/health');
    expect(bad.status).toBe(200);
    expect(bad.body.status).toBe('ok');
    expect(bad.body.apiServer).toEqual(apiStatus);
  });

  test('GET /health reports setup null when the store has none', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.body.setup).toBeNull();
  });

  test('GET /health returns 200 with status ok once the app is up, even when the orchestrator is healthy', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  // ---------------------------------------------------------------------------
  // REM-FIX CRITICAL (post-close holistic recheck, finding 2): HealthController previously
  // returned an unconditional { status: 'ok' } with zero dependency on orchestrator health,
  // so a crash-looping/stuck orchestrator never changed what the UI saw. /health must now
  // surface a degraded signal (still 200 -- this is data for the UI, not a readiness
  // gate; server itself is fine even when orchestrator is stale, see Drawbacks in the
  // Phase 4 plan re: same-pod coupling).
  // ---------------------------------------------------------------------------

  test('GET /health surfaces orchestrator.degraded and the staleness detail from VerdictStoreService, still with a 200 status', async () => {
    fakeStore.getOrchestratorHealth = () => ({
      degraded: true, lastEntryAt: '2026-09-10T00:00:00.000Z', msSinceLastEntry: 999_999, scheduleIntervalMs: 60_000,
    });

    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.orchestrator).toEqual({
      degraded: true, lastEntryAt: '2026-09-10T00:00:00.000Z', msSinceLastEntry: 999_999,
    });
  });

  // ---------------------------------------------------------------------------
  // REM-FIX MEDIUM (post-close holistic recheck, finding 7): getSkippedEntryCount()/
  // getLastSkipAt() were built (P4.1/P4.3 REM-FIX) specifically so a future health endpoint
  // could surface corrupt-line skips, but nothing called them outside their own spec.
  // ---------------------------------------------------------------------------

  test('GET /health surfaces evidenceLog.skippedEntryCount and lastSkipAt from VerdictStoreService', async () => {
    fakeStore.getSkippedEntryCount = () => 3;
    fakeStore.getLastSkipAt = () => '2026-09-10T00:05:00.000Z';

    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.evidenceLog).toEqual({
      skippedEntryCount: 3, lastSkipAt: '2026-09-10T00:05:00.000Z',
      chainValid: null, chainCorruptionDetected: null, chainCheckedAt: null,
    });
  });

  // ---------------------------------------------------------------------------
  // REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): VerdictStoreService.getChainIntegrity()
  // (JsonlAuditStore.verifyChain(), consolidated with the existing ReadStats-based skip
  // detection above) was previously never called by anything in packages/server.
  // ---------------------------------------------------------------------------

  test('GET /health surfaces evidenceLog.chainValid/chainCorruptionDetected/chainCheckedAt from VerdictStoreService.getChainIntegrity()', async () => {
    fakeStore.getChainIntegrity = () => ({
      valid: false, corruptionDetected: true, brokenAt: 7, checkedAt: '2026-09-10T00:06:00.000Z',
    });

    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.evidenceLog).toEqual({
      skippedEntryCount: 0, lastSkipAt: null,
      chainValid: false, chainCorruptionDetected: true, chainCheckedAt: '2026-09-10T00:06:00.000Z',
    });
  });
});

describe('HealthController clusters (ADR 0013 D18)', () => {
  const store = {
    getOrchestratorHealth: () => ({ degraded: false, lastEntryAt: null, msSinceLastEntry: null, scheduleIntervalMs: 60_000 }),
    getSkippedEntryCount: () => 0, getLastSkipAt: () => null, getChainIntegrity: () => null,
  };
  async function boot(clusters?: unknown) {
    const mod = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: VerdictStoreService, useValue: store },
        { provide: ApiServerCheckService, useValue: { status: () => ({ state: 'pending', checkedAt: null, hint: null }) } },
        ...(clusters ? [{ provide: ClustersService, useValue: clusters }] : []),
      ],
    }).compile();
    const app = mod.createNestApplication();
    await app.init();
    return app;
  }

  test('a single-cluster response has no clusters key at all', async () => {
    const res = await request((await boot()).getHttpServer()).get('/health');
    expect('clusters' in res.body).toBe(false);
    const noRemote = await request((await boot({ hasRemote: () => false, health: () => [] })).getHttpServer()).get('/health');
    expect('clusters' in noRemote.body).toBe(false);
  });

  test('with remote clusters the response lists their health and stays 200 whatever their state', async () => {
    const health = [{ id: 'local', state: 'local' }, { id: 'remote-b', state: 'unreachable' }];
    const res = await request((await boot({ hasRemote: () => true, health: () => health })).getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.clusters).toEqual(health);
  });

  test('a rejected clusters config is data on /health (clusterConfigError), still 200, and absent otherwise', async () => {
    const msg = 'The remote clusters configuration is invalid; no remote cluster is observed until it is fixed. See the server log.';
    const res = await request((await boot({ hasRemote: () => false, health: () => [], configError: () => msg })).getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.clusterConfigError).toBe(msg);
    expect('clusters' in res.body).toBe(false);
    const healthy = await request((await boot({ hasRemote: () => false, health: () => [], configError: () => undefined })).getHttpServer()).get('/health');
    expect('clusterConfigError' in healthy.body).toBe(false);
  });
});

describe('HealthController with read auth on (ADR 0015)', () => {
  let app: INestApplication;

  async function boot(stamp: (res: { locals: Record<string, unknown> }) => void): Promise<void> {
    const store = {
      getOrchestratorHealth: () => ({ degraded: false, lastEntryAt: null, msSinceLastEntry: null, scheduleIntervalMs: 60_000 }),
      getSkippedEntryCount: () => 0,
      getLastSkipAt: () => null,
      getChainIntegrity: () => null,
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: VerdictStoreService, useValue: store },
        { provide: ApiServerCheckService, useValue: { status: () => ({ state: 'ok', checkedAt: null, hint: null }) } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // Stand-in for ReadAuthMiddleware, which stamps res.locals.orbitalAuth only for authenticated requests.
    app.use((_req: unknown, res: { locals: Record<string, unknown> }, next: () => void) => { stamp(res); next(); });
    await app.init();
  }

  afterEach(async () => {
    await app.close();
    delete process.env.ORBITAL_READ_AUTH;
  });

  test('unauthenticated: body is exactly {"status":"ok"}', async () => {
    process.env.ORBITAL_READ_AUTH = 'on';
    await boot(() => undefined);
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  test('authenticated (res.locals.orbitalAuth set): the full body', async () => {
    process.env.ORBITAL_READ_AUTH = 'on';
    await boot((res) => { res.locals.orbitalAuth = 'basic'; });
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('orchestrator');
    expect(res.body).toHaveProperty('evidenceLog');
  });

  test('read auth off: unauthenticated callers still get the full body (BC-1)', async () => {
    await boot(() => undefined);
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.body).toHaveProperty('orchestrator');
  });
});
