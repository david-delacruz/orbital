import { describe, test, expect, beforeEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Verdict } from '@orbital/core';
import { ClusterController, CLUSTER_READER } from './cluster.controller.js';
import { CLUSTER_REGISTRY, ClusterReaderRegistry } from './cluster-reader-registry.js';
import { VerdictStoreService } from '../verdict-store.service.js';
import { NamespaceOutOfScopeError, REMOTE_TIMEOUT_MESSAGE, RemoteReadTimeoutError, type ClusterReader } from './cluster-reader.js';
import { UnknownClusterError } from './cluster-reader-registry.js';

function verdict(evidenceCount: number): Verdict {
  return {
    id: 'VRD-1', severity: 'HIGH', confidence: 0.8, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-10-04T00:00:00.000Z', title: 't', whatHappened: '', timeline: [],
    evidence: Array.from({ length: evidenceCount }, (_, i) => ({
      id: 'E' + (i + 1), source: 'Kubernetes pod status', timestamp: '2026-10-04T00:00:00.000Z',
      rawFields: { phase: 'Pending' }, rawEventRef: `k8s://apps/pods/p-${i + 1}`,
    })),
    checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
  };
}

describe('ClusterController', () => {
  let app: INestApplication;
  const reader = {
    inventory: vi.fn(),
    observe: vi.fn(),
    scope: vi.fn(),
  };
  const store = { getById: (id: string) => (id === 'VRD-1' ? verdict(2) : id === 'VRD-BIG' ? verdict(40) : undefined) };

  beforeEach(async () => {
    vi.restoreAllMocks();
    reader.inventory.mockReset();
    reader.observe.mockReset();
    reader.scope.mockReset();
    const mod = await Test.createTestingModule({
      controllers: [ClusterController],
      providers: [
        { provide: VerdictStoreService, useValue: store },
        { provide: CLUSTER_READER, useValue: reader as unknown as ClusterReader },
      ],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  test('GET /api/resources returns the live inventory', async () => {
    reader.inventory.mockResolvedValue({ namespace: 'apps', fetchedAt: 'now', pods: [], deployments: [], services: [] });
    const res = await request(app.getHttpServer()).get('/api/resources');
    expect(res.status).toBe(200);
    expect(res.body.namespace).toBe('apps');
  });

  test('GET /api/resources?namespace=X reads that namespace', async () => {
    reader.inventory.mockResolvedValue({ namespace: 'team-b', fetchedAt: 'now', pods: [], deployments: [], services: [] });
    const res = await request(app.getHttpServer()).get('/api/resources?namespace=team-b');
    expect(res.status).toBe(200);
    expect(reader.inventory).toHaveBeenCalledWith('team-b');
  });

  test('GET /api/resources answers 400 namespace-out-of-scope for a namespace outside the scope', async () => {
    reader.inventory.mockRejectedValue(new NamespaceOutOfScopeError());
    const res = await request(app.getHttpServer()).get('/api/resources?namespace=kube-system');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'namespace-out-of-scope' });
  });

  test('GET /api/scope returns the mode and the resolved namespaces', async () => {
    reader.scope.mockResolvedValue({ mode: 'all', namespaces: ['team-a', 'team-b'] });
    const res = await request(app.getHttpServer()).get('/api/scope');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: 'all', namespaces: ['team-a', 'team-b'] });
  });

  test('GET /api/scope caps the namespace list at 500 and says so with the total', async () => {
    const all = Array.from({ length: 700 }, (_, i) => `ns-${String(i).padStart(4, '0')}`);
    reader.scope.mockResolvedValue({ mode: 'all', namespaces: all });
    const res = await request(app.getHttpServer()).get('/api/scope');
    expect(res.status).toBe(200);
    expect(res.body.namespaces).toEqual(all.slice(0, 500));
    expect(res.body.truncated).toBe(true);
    expect(res.body.total).toBe(700);
  });

  test('GET /api/scope with exactly 500 namespaces is not truncated and carries no flag', async () => {
    const all = Array.from({ length: 500 }, (_, i) => `ns-${i}`);
    reader.scope.mockResolvedValue({ mode: 'all', namespaces: all });
    const res = await request(app.getHttpServer()).get('/api/scope');
    expect(res.body).toEqual({ mode: 'all', namespaces: all });
  });

  test('GET /api/scope answers 502 with a generic error when the namespace list fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reader.scope.mockRejectedValue(new Error('connect ECONNREFUSED 10.43.0.1:443'));
    const res = await request(app.getHttpServer()).get('/api/scope');
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('10.43.0.1');
  });

  test('GET /api/resources answers 502 with a generic error when the cluster is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reader.inventory.mockRejectedValue(new Error('connect ECONNREFUSED 10.43.0.1:443'));
    const res = await request(app.getHttpServer()).get('/api/resources');
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('10.43.0.1');
  });

  test('GET /api/verdicts/:id/live observes each evidence ref with its saved snapshot', async () => {
    reader.observe.mockImplementation(async (ref: string) => ({ ref, state: 'found', facts: ['phase Running'], drift: [] }));
    const res = await request(app.getHttpServer()).get('/api/verdicts/VRD-1/live');
    expect(res.status).toBe(200);
    expect(res.body.verdictId).toBe('VRD-1');
    expect(res.body.results.map((r: { evidenceId: string }) => r.evidenceId)).toEqual(['E1', 'E2']);
    expect(reader.observe).toHaveBeenCalledWith('k8s://apps/pods/p-1', { phase: 'Pending' });
    expect(typeof res.body.checkedAt).toBe('string');
  });

  test('caps the number of cluster reads a single verdict can trigger', async () => {
    reader.observe.mockResolvedValue({ ref: 'x', state: 'found', facts: [], drift: [] });
    const res = await request(app.getHttpServer()).get('/api/verdicts/VRD-BIG/live');
    expect(res.status).toBe(200);
    expect(reader.observe).toHaveBeenCalledTimes(10);
  });

  test('unknown verdict is a 404 and touches no cluster API', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts/nope/live');
    expect(res.status).toBe(404);
    expect(reader.observe).not.toHaveBeenCalled();
  });
});

describe('ClusterController across clusters (ADR 0013)', () => {
  let app: INestApplication;
  const localReader = { inventory: vi.fn(), observe: vi.fn(), scope: vi.fn() };
  const remoteReader = { inventory: vi.fn(), observe: vi.fn(), scope: vi.fn() };
  const remoteVerdict = { ...verdict(1), id: 'VRD-R', cluster: 'remote-b' };
  const orphanVerdict = { ...verdict(1), id: 'VRD-O', cluster: 'gone' };
  const store = { getById: (id: string) => (id === 'VRD-R' ? remoteVerdict : id === 'VRD-O' ? orphanVerdict : id === 'VRD-1' ? verdict(1) : undefined) };

  beforeEach(async () => {
    for (const r of [localReader, remoteReader]) for (const f of Object.values(r)) f.mockReset();
    const registry = {
      has: (id: string) => id === 'local' || id === 'remote-b',
      reader: (id: string | undefined) => {
        if (id === undefined || id === 'local') return localReader;
        if (id === 'remote-b') return remoteReader;
        throw new UnknownClusterError();
      },
    };
    const mod = await Test.createTestingModule({
      controllers: [ClusterController],
      providers: [
        { provide: VerdictStoreService, useValue: store },
        { provide: CLUSTER_READER, useValue: localReader },
        { provide: CLUSTER_REGISTRY, useValue: registry as unknown as ClusterReaderRegistry },
      ],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  test('no cluster param: the local reader, and the response is exactly the local inventory (no cluster key)', async () => {
    const inv = { namespace: 'apps', fetchedAt: 'now', pods: [], deployments: [], services: [] };
    localReader.inventory.mockResolvedValue(inv);
    const res = await request(app.getHttpServer()).get('/api/resources');
    expect(res.body).toEqual(inv);
    expect(remoteReader.inventory).not.toHaveBeenCalled();
  });

  test('?cluster=remote-b&namespace=b2 reads through the remote reader and says which cluster it is', async () => {
    remoteReader.inventory.mockResolvedValue({ namespace: 'b2', fetchedAt: 'now', pods: [], deployments: [], services: [] });
    const res = await request(app.getHttpServer()).get('/api/resources?cluster=remote-b&namespace=b2');
    expect(res.status).toBe(200);
    expect(res.body.cluster).toBe('remote-b');
    expect(remoteReader.inventory).toHaveBeenCalledWith('b2');
    expect(localReader.inventory).not.toHaveBeenCalled();
  });

  test('E22: an unknown cluster is 404 unknown-cluster with no read', async () => {
    const res = await request(app.getHttpServer()).get('/api/resources?cluster=nope');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: 'unknown-cluster' });
    expect(localReader.inventory).not.toHaveBeenCalled();
    expect(remoteReader.inventory).not.toHaveBeenCalled();
  });

  test('a namespace outside the remote cluster is refused as out of scope', async () => {
    remoteReader.inventory.mockRejectedValue(new NamespaceOutOfScopeError());
    const res = await request(app.getHttpServer()).get('/api/resources?cluster=remote-b&namespace=kube-system');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'namespace-out-of-scope' });
  });

  test('a failing remote read is a 502 with a fixed body that has no address or error text', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    remoteReader.inventory.mockRejectedValue(new Error('connect ECONNREFUSED 192.0.2.10:6443'));
    const res = await request(app.getHttpServer()).get('/api/resources?cluster=remote-b');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'cluster-unavailable' });
    expect(spy.mock.calls.map((c) => c.join(' ')).join('\n')).not.toContain('192.0.2.10');
  });

  test('a remote read that times out is a 504 with the fixed timeout sentence and no address', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    remoteReader.inventory.mockRejectedValue(new RemoteReadTimeoutError());
    const res = await request(app.getHttpServer()).get('/api/resources?cluster=remote-b');
    expect(res.status).toBe(504);
    expect(res.body).toEqual({ error: 'cluster-timeout', message: REMOTE_TIMEOUT_MESSAGE });
    expect(spy.mock.calls.map((c) => c.join(' ')).join('\n')).not.toContain('192.0.2.10');
  });

  test('verdicts/:id/live reads the verdict\'s own cluster, never the local one', async () => {
    remoteReader.observe.mockResolvedValue({ ref: 'r', state: 'found', facts: [], drift: [] });
    const res = await request(app.getHttpServer()).get('/api/verdicts/VRD-R/live');
    expect(res.status).toBe(200);
    expect(remoteReader.observe).toHaveBeenCalledTimes(1);
    expect(localReader.observe).not.toHaveBeenCalled();
  });

  test('live check of a verdict from a cluster that is no longer configured answers unsupported with zero reads', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts/VRD-O/live');
    expect(res.status).toBe(200);
    expect(res.body.results.map((r: { state: string }) => r.state)).toEqual(['unsupported']);
    expect(localReader.observe).not.toHaveBeenCalled();
    expect(remoteReader.observe).not.toHaveBeenCalled();
  });

  test('/api/scope?cluster=remote-b returns that cluster\'s configured namespaces', async () => {
    remoteReader.scope.mockResolvedValue({ mode: 'list', namespaces: ['b', 'b2'] });
    const res = await request(app.getHttpServer()).get('/api/scope?cluster=remote-b');
    expect(res.body).toEqual({ mode: 'list', namespaces: ['b', 'b2'] });
  });
});
