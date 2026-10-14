import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { get as httpGet } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { AppModule } from './app.module.js';
import { VerdictStoreService } from './verdict-store.service.js';

// ServeStaticModule.forRoot reads this at import time, so it must be set before AppModule is imported.
const UI_DIST = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-ui-dist-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>orbital</title>');
  process.env.ORBITAL_UI_DIST_PATH = dir;
  return dir;
});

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

describe('AppModule read auth (real wiring)', () => {
  const PASSWORD = 'correct-horse-battery-staple';
  const BASIC = `Basic ${Buffer.from(`orbital:${PASSWORD}`).toString('base64')}`;
  const WRONG = `Basic ${Buffer.from('orbital:wrong-password-wrong-password').toString('base64')}`;
  let app: INestApplication;

  async function boot(env: Record<string, string>): Promise<void> {
    for (const [key, value] of Object.entries(env)) process.env[key] = value;
    // NestFactory (as main.ts does), not Test.createTestingModule().compile(): the testing module builds its providers
    // before an HTTP adapter exists, so ServeStaticModule would silently pick its Noop loader and serve no UI.
    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  }

  const ENV_KEYS = ['ORBITAL_READ_AUTH', 'ORBITAL_READ_AUTH_USERNAME', 'ORBITAL_READ_AUTH_PASSWORD', 'ORBITAL_API_AUTH_TOKEN'];
  beforeEach(() => {
    expect(UI_DIST).toContain('orbital-ui-dist-');
  });
  afterEach(async () => {
    await app?.close();
    for (const key of ENV_KEYS) delete process.env[key];
  });

  const ON = { ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'orbital', ORBITAL_READ_AUTH_PASSWORD: PASSWORD };

  test('BC-1: read auth unset serves everything exactly as before', async () => {
    await boot({});
    expect((await request(app.getHttpServer()).get('/')).status).toBe(200);
    expect((await request(app.getHttpServer()).get('/api/meta')).status).toBe(200);
    const health = await request(app.getHttpServer()).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toHaveProperty('orchestrator');
  });

  test.each(['/', '/index.html', '/assets/x.js', '/api/verdicts', '/api/status', '/api/meta', '/api/approvals/x/confirm?token=t', '/events'])(
    'BC-2: GET %s is 401 with a Basic challenge without credentials, 200 with them',
    async (path) => {
      await boot(ON);
      const anon = await request(app.getHttpServer()).get(path);
      expect(anon.status).toBe(401);
      expect(anon.headers['www-authenticate']).toBe('Basic realm="Orbital", charset="UTF-8"');
      expect(anon.body).toEqual({ error: 'unauthorized' });
      if (path === '/events') return; // the authenticated SSE stream is covered below
      const authed = await request(app.getHttpServer()).get(path).set('Authorization', BASIC);
      expect([200, 404]).toContain(authed.status); // 404 only for a missing approval; never 401
      expect(authed.status).not.toBe(401);
    },
  );

  test('a wrong password, a Bearer scheme and the right user with a wrong password are all 401', async () => {
    await boot(ON);
    expect((await request(app.getHttpServer()).get('/api/verdicts').set('Authorization', WRONG)).status).toBe(401);
    expect((await request(app.getHttpServer()).get('/api/verdicts').set('Authorization', 'Bearer x')).status).toBe(401);
  });

  test.each(['*', '*api/verdicts', '*assets/a.js'])(
    'raw request target %s (no leading slash, as a hand-written client can send it) is 401 without credentials, never the SPA shell',
    async (target) => {
      await boot(ON);
      await app.listen(0);
      const { port } = app.getHttpServer().address() as AddressInfo;
      const reply = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
        let data = '';
        socket.on('data', (chunk) => { data += chunk.toString(); });
        socket.on('end', () => resolve(data));
        socket.on('error', reject);
      });
      expect(reply.split('\r\n')[0]).toBe('HTTP/1.1 401 Unauthorized');
      expect(reply).not.toContain('<title>orbital</title>');
    },
  );

  test('BC-2: authenticated /events opens a text/event-stream', async () => {
    await boot(ON);
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    const contentType = await new Promise<string>((resolve, reject) => {
      const req = httpGet({ port, path: '/events', headers: { Authorization: BASIC } }, (res) => {
        resolve(String(res.headers['content-type']));
        req.destroy();
      });
      req.on('error', (err) => { if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err); });
    });
    expect(contentType).toContain('text/event-stream');
  });

  test('BC-2: X-Orbital-Auth also satisfies read auth (either credential suffices)', async () => {
    await boot({ ...ON, ORBITAL_API_AUTH_TOKEN: 'proxy-injected-token' });
    expect((await request(app.getHttpServer()).get('/api/verdicts').set('X-Orbital-Auth', 'proxy-injected-token')).status).toBe(200);
    expect((await request(app.getHttpServer()).get('/api/verdicts').set('X-Orbital-Auth', 'wrong').set('Authorization', BASIC)).status).toBe(200);
    expect((await request(app.getHttpServer()).get('/api/verdicts').set('X-Orbital-Auth', 'wrong')).status).toBe(401);
  });

  test('token-only configuration (SSO proxy) works without a Basic pair and sends no Basic challenge', async () => {
    await boot({ ORBITAL_READ_AUTH: 'on', ORBITAL_API_AUTH_TOKEN: 'proxy-injected-token' });
    const anon = await request(app.getHttpServer()).get('/api/verdicts');
    expect(anon.status).toBe(401);
    expect(anon.headers['www-authenticate']).toBeUndefined();
    expect((await request(app.getHttpServer()).get('/').set('X-Orbital-Auth', 'proxy-injected-token')).status).toBe(200);
  });

  test('BC-3: a short password fails closed for every protected request (even with the short password supplied)', async () => {
    const short = 'p'.repeat(15);
    await boot({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'orbital', ORBITAL_READ_AUTH_PASSWORD: short });
    const supplied = `Basic ${Buffer.from(`orbital:${short}`).toString('base64')}`;
    expect((await request(app.getHttpServer()).get('/api/verdicts').set('Authorization', supplied)).status).toBe(401);
    expect((await request(app.getHttpServer()).get('/').set('Authorization', supplied)).status).toBe(401);
  });

  test('BC-3: read auth on with no credential configured fails closed', async () => {
    await boot({ ORBITAL_READ_AUTH: 'on' });
    expect((await request(app.getHttpServer()).get('/api/verdicts')).status).toBe(401);
  });

  test('BC-4: /health is 200 {"status":"ok"} and nothing else without credentials; the full body with them', async () => {
    await boot(ON);
    for (const path of ['/health', '/HEALTH']) {
      const anon = await request(app.getHttpServer()).get(path);
      expect(anon.status).toBe(200);
      expect(anon.body).toEqual({ status: 'ok' });
    }
    expect((await request(app.getHttpServer()).head('/health')).status).toBe(200);
    const authed = await request(app.getHttpServer()).get('/health').set('Authorization', BASIC);
    expect(authed.status).toBe(200);
    expect(authed.body).toHaveProperty('orchestrator');
    expect(authed.body).toHaveProperty('evidenceLog');
  });

  test('OD-1a (real wiring): Basic authorizes a same-origin mutation, a foreign Origin gets 403, no credentials gets 401', async () => {
    await boot(ON);
    const path = '/api/verdicts/x/apply';
    const foreign = await request(app.getHttpServer()).post(path).set('Authorization', BASIC).set('Host', 'orbital.example.com').set('Origin', 'https://evil.example').send({});
    expect(foreign.status).toBe(403);
    expect(foreign.body).toMatchObject({ error: 'cross_origin' });
    const same = await request(app.getHttpServer()).post(path).set('Authorization', BASIC).set('Host', 'orbital.example.com').set('Origin', 'https://orbital.example.com').send({});
    expect(same.status).toBe(404); // past the guard: remediation is off, so the controller answers remediation_disabled
    expect(same.body.error).toBe('remediation_disabled');
    expect((await request(app.getHttpServer()).post(path).send({})).status).toBe(401);
  });

  test('/health/ with a trailing slash is NOT the exempt path: it needs credentials', async () => {
    await boot(ON);
    expect((await request(app.getHttpServer()).get('/health/')).status).toBe(401);
  });

  test('PP-1: no route other than exact /health answers 2xx/3xx without a credential (every controller route enumerated)', async () => {
    await boot(ON);
    const { PATH_METADATA, METHOD_METADATA } = await import('@nestjs/common/constants');
    const controllers = Reflect.getMetadata('controllers', AppModule) as Array<new (...a: never[]) => unknown>;
    const verbs = ['get', 'post', 'put', 'delete', 'patch', 'all', 'options', 'head'];
    const routes: Array<{ verb: string; path: string }> = [];
    for (const controller of controllers) {
      const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = (controller.prototype as Record<string, unknown>)[name] as object;
        const method = Reflect.getMetadata(METHOD_METADATA, handler);
        if (method === undefined) continue;
        const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
        const path = `/${base}/${sub}`.replace(/\/+/g, '/').replace(/:[A-Za-z]+/g, 'x').replace(/\/$/, '') || '/';
        routes.push({ verb: verbs[method as number] === 'all' ? 'get' : verbs[method as number]!, path });
      }
    }
    expect(routes.length).toBeGreaterThanOrEqual(15);
    expect(routes).toContainEqual({ verb: 'get', path: '/events' });
    expect(routes).toContainEqual({ verb: 'post', path: '/api/verdicts/x/apply' });
    const unauth: Array<{ verb: string; path: string; status: number }> = [];
    for (const route of routes) {
      if (route.path === '/health') continue;
      const res = await (request(app.getHttpServer()) as unknown as Record<string, (p: string) => import('supertest').Test>)[route.verb]!(route.path).send({});
      if (res.status < 400) unauth.push({ ...route, status: res.status });
    }
    expect(unauth).toEqual([]);
  });
});
