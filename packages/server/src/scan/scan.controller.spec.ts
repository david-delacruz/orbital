import { describe, test, expect, beforeEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ClustersService } from '../cluster/clusters.service.js';
import { ScanController, ORCHESTRATOR_CLIENT, resolveOrchestratorPort, type OrchestratorClient } from './scan.controller.js';

describe('resolveOrchestratorPort', () => {
  test('defaults to 9091', () => {
    expect(resolveOrchestratorPort({})).toBe(9091);
  });

  test('uses an explicit valid port', () => {
    expect(resolveOrchestratorPort({ ORBITAL_SCAN_TARGET_PORT: '9191' })).toBe(9191);
  });

  test('ignores a Kubernetes-injected service variable such as ORBITAL_ORCHESTRATOR_INTERNAL_PORT=tcp://10.43.0.9:9091', () => {
    // Kubernetes injects <SERVICE_NAME>_PORT for every Service in the namespace. The Service is
    // named orbital-orchestrator-internal, so an env var with that name holds a URL, not a number:
    // the first version read it and produced http://127.0.0.1:NaN in production.
    expect(resolveOrchestratorPort({ ORBITAL_ORCHESTRATOR_INTERNAL_PORT: 'tcp://10.43.0.9:9091' })).toBe(9091);
  });

  test.each(['', 'abc', '0', '70000', '-1', '90.5'])('falls back to 9091 for the invalid value %j', (bad) => {
    expect(resolveOrchestratorPort({ ORBITAL_SCAN_TARGET_PORT: bad })).toBe(9091);
  });
});

describe('ScanController', () => {
  let app: INestApplication;
  const client = { get: vi.fn(), post: vi.fn() } satisfies OrchestratorClient;

  beforeEach(async () => {
    client.get.mockReset();
    client.post.mockReset();
    const mod = await Test.createTestingModule({
      controllers: [ScanController],
      providers: [{ provide: ORCHESTRATOR_CLIENT, useValue: client }],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  test('GET /api/scan relays the orchestrator status', async () => {
    client.get.mockResolvedValue({ status: 200, body: { running: true, orbits: ['network'] } });
    const res = await request(app.getHttpServer()).get('/api/scan');
    expect(res.status).toBe(200);
    expect(res.body.running).toBe(true);
  });

  test('POST /api/scan with no body scans everything', async () => {
    client.post.mockResolvedValue({ status: 202, body: { accepted: true, orbits: ['workloads', 'network'] } });
    const res = await request(app.getHttpServer()).post('/api/scan').send({});
    expect(res.status).toBe(202);
    expect(client.post).toHaveBeenCalledWith({});
  });

  test('POST /api/scan passes a valid orbit list through, lower-cased', async () => {
    client.post.mockResolvedValue({ status: 202, body: { accepted: true, orbits: ['network'] } });
    await request(app.getHttpServer()).post('/api/scan').send({ orbits: ['Network'] });
    expect(client.post).toHaveBeenCalledWith({ orbits: ['network'] });
  });

  test.each([
    [{ orbits: ['orchestrator'] }],
    [{ orbits: ['network; rm -rf /'] }],
    [{ orbits: 'network' }],
    [{ orbits: [1] }],
    [{ orbits: ['network', 'network', 'network', 'network', 'network'] }],
  ])('rejects %j before it reaches the orchestrator', async (body) => {
    const res = await request(app.getHttpServer()).post('/api/scan').send(body);
    expect(res.status).toBe(400);
    expect(client.post).not.toHaveBeenCalled();
  });

  test.each([409, 429])('relays the orchestrator refusal %i with its message', async (status) => {
    client.post.mockResolvedValue({ status, body: { accepted: false, reason: 'cooldown', message: 'Please wait 30s before scanning again.' } });
    const res = await request(app.getHttpServer()).post('/api/scan').send({});
    expect(res.status).toBe(status);
    expect(res.body.message).toContain('Please wait');
  });

  test('answers 502 with a generic error when the orchestrator cannot be reached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    client.post.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:9091'));
    const res = await request(app.getHttpServer()).post('/api/scan').send({});
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('9091');
  });
});

describe('ScanController cluster (ADR 0013)', () => {
  let app: INestApplication;
  const client = { get: vi.fn(), post: vi.fn() } satisfies OrchestratorClient;

  beforeEach(async () => {
    client.get.mockReset();
    client.post.mockReset();
    const mod = await Test.createTestingModule({
      controllers: [ScanController],
      providers: [
        { provide: ORCHESTRATOR_CLIENT, useValue: client },
        { provide: ClustersService, useValue: { knownIds: () => ['local', 'remote-b'] } },
      ],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  test('a known remote cluster is forwarded with the orbits', async () => {
    client.post.mockResolvedValue({ status: 202, body: { accepted: true } });
    await request(app.getHttpServer()).post('/api/scan').send({ orbits: ['Network'], cluster: 'remote-b' });
    expect(client.post).toHaveBeenCalledWith({ orbits: ['network'], cluster: 'remote-b' });
  });

  test('"local" is the default and is not forwarded', async () => {
    client.post.mockResolvedValue({ status: 202, body: { accepted: true } });
    await request(app.getHttpServer()).post('/api/scan').send({ cluster: 'local' });
    expect(client.post).toHaveBeenCalledWith({});
  });

  test.each([['nope'], ['Bad Name'], [5], [['remote-b']]])('E22: an unknown or malformed cluster %j is 400 invalid_cluster before the orchestrator', async (cluster) => {
    const res = await request(app.getHttpServer()).post('/api/scan').send({ cluster });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'invalid_cluster' });
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe('ScanController without a clusters service (single-cluster setup)', () => {
  test('any cluster other than local is refused', async () => {
    const client = { get: vi.fn(), post: vi.fn() } satisfies OrchestratorClient;
    const mod = await Test.createTestingModule({ controllers: [ScanController], providers: [{ provide: ORCHESTRATOR_CLIENT, useValue: client }] }).compile();
    const app = mod.createNestApplication();
    await app.init();
    expect((await request(app.getHttpServer()).post('/api/scan').send({ cluster: 'remote-b' })).status).toBe(400);
    expect(client.post).not.toHaveBeenCalled();
  });
});
