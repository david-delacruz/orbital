import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { CLUSTER_FAILURE_MESSAGE, CLUSTER_HEALTH_STATES, type RemoteClusterConfig } from '@orbital/core';
import { ClustersController } from './clusters.controller.js';
import { ClustersService, CLUSTER_HEALTH_SOURCE } from './clusters.service.js';
import { VerdictStoreService } from '../verdict-store.service.js';

const remote = (name: string, namespaces = ['orbital-evals']): RemoteClusterConfig => ({
  name, displayName: `${name} box`, server: 'https://192.0.2.10:6443', credentialsDir: `/etc/orbital-clusters/creds/${name}`,
  namespaces, scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3600000,
});
const local = { id: 'local' as const, displayName: 'ovh-k3s', kind: 'in-cluster' as const, namespaces: ['apps'] };
const storeStub = {
  investigationHealthFor: vi.fn((id: string) => ({ failing: id === 'remote-b', degraded: false, mode: 'ticks' })),
  setupFor: vi.fn((id: string) => ({ state: id === 'remote-b' ? 'kube_api_unreachable' : 'nothing_found' })),
};

async function boot(remotes: RemoteClusterConfig[], source: () => Promise<unknown>, configError?: string): Promise<INestApplication> {
  const mod = await Test.createTestingModule({
    controllers: [ClustersController],
    providers: [
      { provide: VerdictStoreService, useValue: storeStub },
      { provide: CLUSTER_HEALTH_SOURCE, useValue: source },
      { provide: ClustersService, useFactory: (s: typeof storeStub, src: () => Promise<unknown>) => new ClustersService({ local, remote: remotes, ...(configError ? { configError } : {}) }, s as never, src), inject: [VerdictStoreService, CLUSTER_HEALTH_SOURCE] },
    ],
  }).compile();
  const app = mod.createNestApplication();
  await app.init();
  return app;
}

describe('GET /api/clusters', () => {
  beforeEach(() => vi.clearAllMocks());

  test('single cluster: only the local entry, state "local", with its investigations and setup', async () => {
    const source = vi.fn();
    const app = await boot([], source);
    const res = await request(app.getHttpServer()).get('/api/clusters');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{
      id: 'local', displayName: 'ovh-k3s', kind: 'in-cluster', state: 'local', namespaces: ['apps'], message: null,
      lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null,
      investigations: { failing: false, degraded: false, mode: 'ticks' }, setup: { state: 'nothing_found' },
    }]);
    expect(source).not.toHaveBeenCalled(); // no remote clusters: the orchestrator is not even asked
  });

  test('remote clusters take their state from the orchestrator and keep their own investigations and setup', async () => {
    const app = await boot([remote('remote-b')], async () => [{
      id: 'remote-b', state: 'reachable', lastCheckedAt: '2026-10-08T10:00:00.000Z', lastOkAt: '2026-10-08T10:00:00.000Z',
      consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: '2027-01-06T10:00:00.000Z',
    }]);
    const body = (await request(app.getHttpServer()).get('/api/clusters')).body;
    expect(body.map((c: { id: string }) => c.id)).toEqual(['local', 'remote-b']);
    expect(body[1]).toEqual({
      id: 'remote-b', displayName: 'remote-b box', kind: 'remote', state: 'reachable', namespaces: ['orbital-evals'], message: null,
      lastCheckedAt: '2026-10-08T10:00:00.000Z', lastOkAt: '2026-10-08T10:00:00.000Z', consecutiveFailures: 0, nextAttemptAt: null,
      tokenExpiresAt: '2027-01-06T10:00:00.000Z',
      investigations: { failing: true, degraded: false, mode: 'ticks' }, setup: { state: 'kube_api_unreachable' },
    });
  });

  test('PP4: whatever the orchestrator says, the message is the fixed sentence of the state, and nothing else leaks', async () => {
    const hostile = 'connect ECONNREFUSED 100.64.1.2:6443 Bearer eyJhbGciOi.payload.sig k8s://secret-ns/pods/x';
    const app = await boot([remote('remote-b'), remote('remote-c')], async () => [
      { id: 'remote-b', state: 'unreachable', message: hostile, server: 'https://100.64.1.2:6443', token: 'eyJhbGciOi.payload.sig', namespaces: ['secret-ns'], displayName: hostile,
        lastCheckedAt: hostile, lastOkAt: null, consecutiveFailures: 3, nextAttemptAt: '2026-10-08T10:05:00.000Z', tokenExpiresAt: 'not a date' },
      { id: 'remote-c', state: 'bogus-state', message: hostile },
      { id: 'remote-zzz', state: 'reachable' },
    ]);
    const res = await request(app.getHttpServer()).get('/api/clusters');
    const text = JSON.stringify(res.body);
    for (const leak of ['100.64.1.2', 'eyJhbGciOi', 'secret-ns', 'ECONNREFUSED', 'Bearer', 'remote-zzz']) expect(text).not.toContain(leak);
    const [, b, c] = res.body;
    expect(b).toMatchObject({ state: 'unreachable', message: CLUSTER_FAILURE_MESSAGE.unreachable, lastCheckedAt: null, tokenExpiresAt: null, consecutiveFailures: 3, namespaces: ['orbital-evals'], displayName: 'remote-b box' });
    expect(c).toMatchObject({ state: 'unknown', message: null });
    expect(res.body).toHaveLength(3);
    expect(CLUSTER_HEALTH_STATES).toContain(b.state);
  });

  test.each([
    ['the orchestrator is unreachable', async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9091'); }],
    ['it answers with a non-array', async () => ({ clusters: 'x' })],
    ['it answers with garbage entries', async () => [null, 5, 'x', { state: 'reachable' }]],
  ])('E23: %s: every remote cluster is listed as unknown, never a 5xx', async (_n, source) => {
    const app = await boot([remote('remote-b')], source);
    const res = await request(app.getHttpServer()).get('/api/clusters');
    expect(res.status).toBe(200);
    expect(res.body[1]).toMatchObject({ id: 'remote-b', state: 'unknown', message: null });
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
  });

  test('the health snapshot for /health is synchronous, without investigations, and unknown before the first refresh', async () => {
    const svc = new ClustersService({ local, remote: [remote('remote-b')] }, storeStub as never, async () => []);
    expect(svc.health().map((c) => [c.id, c.state])).toEqual([['local', 'local'], ['remote-b', 'unknown']]);
    expect(Object.keys(svc.health()[0]!)).not.toContain('investigations');
    expect(svc.knownIds()).toEqual(['local', 'remote-b']);
    expect(svc.hasRemote()).toBe(true);
  });

  test('a rejected clusters config shows on the local entry as the fixed sentence, and nowhere else', async () => {
    const source = vi.fn();
    const app = await boot([], source, 'The remote clusters configuration is invalid; no remote cluster is observed until it is fixed. See the server log.');
    const res = await request(app.getHttpServer()).get('/api/clusters');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ id: 'local', state: 'local', configError: 'The remote clusters configuration is invalid; no remote cluster is observed until it is fixed. See the server log.' });
    expect(source).not.toHaveBeenCalled();
  });

  test('a valid or absent config adds no configError key at all', async () => {
    const res = await request((await boot([], vi.fn())).getHttpServer()).get('/api/clusters');
    expect('configError' in res.body[0]).toBe(false);
  });
});
