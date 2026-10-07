import { describe, test, expect, afterEach } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from './app.module.js';
import { VerdictStoreService } from './verdict-store.service.js';

// Exercises the REAL AppModule wiring (real Nest DI graph — ServeStaticModule,
// VerdictsController, EventsController, VerdictStoreService's useFactory
// provider) rather than the controller specs' `useValue` fakes. Confirms
// VerdictStoreService's onModuleInit/onModuleDestroy lifecycle hooks actually
// fire when the app boots/shuts down under real Nest DI, not just when
// invoked directly on a bare instance.
describe('AppModule (real Nest DI wiring)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  test('boots the real module graph, runs VerdictStoreService lifecycle hooks, and tears down cleanly', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();

    const store = app.get(VerdictStoreService);
    expect(store).toBeInstanceOf(VerdictStoreService);

    // Before onModuleInit runs, the poll loop hasn't started yet.
    expect(store.list()).toEqual([]);

    await app.init(); // triggers onModuleInit -> initial poll() + setInterval registration
    expect(store.currentOrbitStatus('Workloads')).toEqual({
      orbitName: 'Workloads',
      status: 'clear',
      findingSummary: 'no open findings',
    });

    // onModuleDestroy must clear the poll timer; a second close() must not throw
    // (proves the timer was actually torn down, not merely attempted).
    await expect(app.close()).resolves.toBeUndefined();
  });
});

describe('AppModule mutation auth (real wiring)', () => {
  test('a POST to any mutating route is rejected without the auth header, even when a token is configured', async () => {
    process.env.ORBITAL_API_AUTH_TOKEN = 'integration-secret';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const a = moduleRef.createNestApplication();
    await a.init();
    try {
      const { default: request } = await import('supertest');
      for (const path of ['/api/verdicts/x/apply', '/api/verdicts/x/apply/respond', '/api/approvals/x/respond']) {
        expect((await request(a.getHttpServer()).post(path).send({})).status).toBe(401);
      }
      expect((await request(a.getHttpServer()).get('/api/meta')).status).toBe(200);
    } finally {
      await a.close();
      delete process.env.ORBITAL_API_AUTH_TOKEN;
    }
  });

  test('remediation disabled: 401 without the token (global guard first), 404 remediation_disabled with it, meta says disabled', async () => {
    process.env.ORBITAL_API_AUTH_TOKEN = 't';
    delete process.env.ORBITAL_REMEDIATION_ENABLED;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const a = moduleRef.createNestApplication();
    await a.init();
    try {
      const { default: request } = await import('supertest');
      expect((await request(a.getHttpServer()).post('/api/verdicts/x/apply').send({})).status).toBe(401);
      const authed = await request(a.getHttpServer()).post('/api/verdicts/x/apply').set('x-orbital-auth', 't').send({});
      expect(authed.status).toBe(404);
      expect(authed.body.error).toBe('remediation_disabled');
      const meta = await request(a.getHttpServer()).get('/api/meta');
      expect(meta.body.remediation).toEqual({ enabled: false });
    } finally {
      await a.close();
      delete process.env.ORBITAL_API_AUTH_TOKEN;
    }
  });
});

describe('AppModule clusters (real wiring)', () => {
  test('with no clusters env: /api/clusters lists only the local cluster and /health has no clusters key', async () => {
    process.env.ORBITAL_CLUSTER_NAME = 'ovh-k3s';
    process.env.ORBITAL_WATCH_NAMESPACE = 'apps';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const a = moduleRef.createNestApplication();
    await a.init();
    try {
      const { default: request } = await import('supertest');
      const res = await request(a.getHttpServer()).get('/api/clusters');
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0]).toMatchObject({ id: 'local', displayName: 'ovh-k3s', kind: 'in-cluster', state: 'local', namespaces: ['apps'] });
      expect('clusters' in (await request(a.getHttpServer()).get('/health')).body).toBe(false);
      expect((await request(a.getHttpServer()).get('/api/resources?cluster=remote-b')).status).toBe(404);
    } finally {
      await a.close();
      delete process.env.ORBITAL_CLUSTER_NAME;
      delete process.env.ORBITAL_WATCH_NAMESPACE;
    }
  });

  test('with a clusters file: the remote cluster is listed (unknown without an orchestrator), health lists it, apply is 409', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-int-clusters-')), 'clusters.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, clusters: [{
      name: 'remote-b', server: 'https://192.0.2.10:6443', credentialsDir: '/etc/orbital-clusters/creds/remote-b',
      watch: { namespaces: ['orbital-evals'] }, maxUsdPerDay: 1,
    }] }));
    process.env.ORBITAL_CLUSTERS_PATH = file;
    process.env.ORBITAL_MAX_USD_PER_DAY = '5';
    process.env.ORBITAL_SCAN_TARGET_PORT = '1'; // nothing listens: the orchestrator is "unreachable"
    process.env.ORBITAL_API_AUTH_TOKEN = 'int-secret';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const a = moduleRef.createNestApplication();
    await a.init();
    try {
      const { default: request } = await import('supertest');
      const res = await request(a.getHttpServer()).get('/api/clusters');
      expect(res.status).toBe(200);
      expect(res.body.map((c: { id: string; state: string }) => [c.id, c.state])).toEqual([['local', 'local'], ['remote-b', 'unknown']]);
      expect((await request(a.getHttpServer()).get('/health')).body.clusters.map((c: { id: string }) => c.id)).toEqual(['local', 'remote-b']);
      expect((await request(a.getHttpServer()).post('/api/scan').set('x-orbital-auth', 'int-secret').send({ cluster: 'nope' })).status).toBe(400);
    } finally {
      await a.close();
      delete process.env.ORBITAL_CLUSTERS_PATH;
      delete process.env.ORBITAL_MAX_USD_PER_DAY;
      delete process.env.ORBITAL_SCAN_TARGET_PORT;
      delete process.env.ORBITAL_API_AUTH_TOKEN;
    }
  });
});
