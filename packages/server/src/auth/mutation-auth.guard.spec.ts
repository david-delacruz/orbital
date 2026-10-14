import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ApplyController } from '../verdicts/apply.controller.js';
import { ApprovalsController } from '../approvals/approvals.controller.js';
import { VerdictStoreService } from '../verdict-store.service.js';
import { MutationAuthGuard } from './mutation-auth.guard.js';

const SECRET = 'test-secret-value';

describe('MutationAuthGuard', () => {
  let app: INestApplication;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const fakeStore = { getById: () => undefined, list: () => [] };

  beforeEach(async () => {
    process.env.ORBITAL_API_AUTH_TOKEN = SECRET;
    process.env.ORBITAL_REMEDIATION_BASE_URL = 'http://remediation-executor.internal';
    process.env.ORBITAL_REMEDIATION_ENABLED = 'true';
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const moduleRef = await Test.createTestingModule({
      controllers: [ApplyController, ApprovalsController],
      providers: [
        { provide: VerdictStoreService, useValue: fakeStore },
        { provide: APP_GUARD, useClass: MutationAuthGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    fetchSpy.mockRestore();
    delete process.env.ORBITAL_API_AUTH_TOKEN;
    delete process.env.ORBITAL_REMEDIATION_ENABLED;
  });

  const mutations = [
    '/api/verdicts/VRD-1/apply',
    '/api/verdicts/VRD-1/apply/respond',
    '/api/approvals/apr-1/respond',
  ];

  test.each(mutations)('POST %s without the auth header is rejected with 401 and never reaches upstream', async (path) => {
    const res = await request(app.getHttpServer()).post(path).send({ outcome: 'approve', token: 'x' });
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test.each(mutations)('POST %s with a wrong auth header is rejected with 401', async (path) => {
    const res = await request(app.getHttpServer()).post(path).set('X-Orbital-Auth', 'wrong').send({});
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('POST with a same-length wrong header is rejected (constant-time compare path)', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/approvals/apr-1/respond')
      .set('X-Orbital-Auth', 'x'.repeat(SECRET.length))
      .send({});
    expect(res.status).toBe(401);
  });

  test('POST with the correct header passes the guard and reaches the upstream proxy', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/approvals/apr-1/respond')
      .set('X-Orbital-Auth', SECRET)
      .send({ token: 't', outcome: 'approve' });
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('a correct header on a verdict with no record still reaches the controller (404, not 401)', async () => {
    const res = await request(app.getHttpServer()).post('/api/verdicts/VRD-1/apply').set('X-Orbital-Auth', SECRET);
    expect(res.status).toBe(404);
  });

  test('GET requests need no header', async () => {
    const res = await request(app.getHttpServer()).get('/api/approvals/apr-1/confirm');
    expect(res.status).toBe(200);
  });

  test('fails closed: with no token configured even a header-bearing POST is rejected', async () => {
    delete process.env.ORBITAL_API_AUTH_TOKEN;
    const res = await request(app.getHttpServer()).post('/api/approvals/apr-1/respond').set('X-Orbital-Auth', '').send({});
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// OD-1(a): a request that passed Basic read auth (ReadAuthMiddleware stamps res.locals.orbitalAuth = 'basic') may
// also mutate, but only same-origin, because browsers re-send cached Basic credentials on cross-site requests.
describe('MutationAuthGuard token with a trailing newline (Secret file style)', () => {
  test('a token env value ending in a newline is trimmed, so the same token that passes read auth passes the guard', async () => {
    process.env.ORBITAL_API_AUTH_TOKEN = 'proxy-token\n';
    process.env.ORBITAL_REMEDIATION_BASE_URL = 'http://remediation-executor.internal';
    process.env.ORBITAL_REMEDIATION_ENABLED = 'true';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const moduleRef = await Test.createTestingModule({
      controllers: [ApprovalsController],
      providers: [
        { provide: VerdictStoreService, useValue: { getById: () => undefined, list: () => [] } },
        { provide: APP_GUARD, useClass: MutationAuthGuard },
      ],
    }).compile();
    const a = moduleRef.createNestApplication();
    await a.init();
    try {
      const res = await request(a.getHttpServer()).post('/api/approvals/apr-1/respond').set('X-Orbital-Auth', 'proxy-token').send({ token: 't', outcome: 'approve' });
      expect(res.status).toBe(200);
    } finally {
      await a.close();
      fetchSpy.mockRestore();
      delete process.env.ORBITAL_API_AUTH_TOKEN;
      delete process.env.ORBITAL_REMEDIATION_ENABLED;
    }
  });
});

describe('MutationAuthGuard with a Basic-authenticated request (OD-1a)', () => {
  let app: INestApplication;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const fakeStore = { getById: () => undefined, list: () => [] };
  const PATH = '/api/approvals/apr-1/respond';

  async function boot(stamp: 'basic' | 'token' | undefined): Promise<void> {
    process.env.ORBITAL_REMEDIATION_BASE_URL = 'http://remediation-executor.internal';
    process.env.ORBITAL_REMEDIATION_ENABLED = 'true';
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const moduleRef = await Test.createTestingModule({
      controllers: [ApplyController, ApprovalsController],
      providers: [
        { provide: VerdictStoreService, useValue: fakeStore },
        { provide: APP_GUARD, useClass: MutationAuthGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use((_req: unknown, res: { locals: Record<string, unknown> }, next: () => void) => {
      if (stamp) res.locals.orbitalAuth = stamp;
      next();
    });
    await app.init();
  }

  afterEach(async () => {
    await app.close();
    fetchSpy.mockRestore();
    delete process.env.ORBITAL_API_AUTH_TOKEN;
    delete process.env.ORBITAL_REMEDIATION_ENABLED;
  });

  test('Basic-authenticated, same Origin as Host: allowed, with no X-Orbital-Auth and no token configured', async () => {
    await boot('basic');
    const res = await request(app.getHttpServer()).post(PATH).set('Host', 'orbital.example.com').set('Origin', 'https://orbital.example.com').send({ token: 't', outcome: 'approve' });
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('Basic-authenticated, Sec-Fetch-Site same-origin: allowed', async () => {
    await boot('basic');
    const res = await request(app.getHttpServer()).post(PATH).set('Sec-Fetch-Site', 'same-origin').send({ token: 't', outcome: 'approve' });
    expect(res.status).toBe(200);
  });

  test('Basic-authenticated, foreign Origin: 403 cross_origin and never reaches upstream', async () => {
    await boot('basic');
    const res = await request(app.getHttpServer()).post(PATH).set('Host', 'orbital.example.com').set('Origin', 'https://evil.example').send({});
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('cross_origin');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('Basic-authenticated, Origin: null: 403 cross_origin', async () => {
    await boot('basic');
    const res = await request(app.getHttpServer()).post(PATH).set('Origin', 'null').send({});
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('cross_origin');
  });

  test('Basic-authenticated, Sec-Fetch-Site cross-site: 403 cross_origin', async () => {
    await boot('basic');
    const res = await request(app.getHttpServer()).post(PATH).set('Sec-Fetch-Site', 'cross-site').send({});
    expect(res.status).toBe(403);
  });

  test('Basic-authenticated, neither Origin nor Sec-Fetch-Site (curl): allowed', async () => {
    await boot('basic');
    const res = await request(app.getHttpServer()).post(PATH).send({ token: 't', outcome: 'approve' });
    expect(res.status).toBe(200);
  });

  test('not Basic-authenticated and no X-Orbital-Auth: still 401 (same-origin does not help)', async () => {
    await boot(undefined);
    const res = await request(app.getHttpServer()).post(PATH).set('Host', 'orbital.example.com').set('Origin', 'https://orbital.example.com').send({});
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('token-authenticated (proxy header) is unchanged: a foreign Origin does not matter for X-Orbital-Auth', async () => {
    process.env.ORBITAL_API_AUTH_TOKEN = 'proxy-token';
    await boot('token');
    const res = await request(app.getHttpServer()).post(PATH).set('X-Orbital-Auth', 'proxy-token').set('Origin', 'https://evil.example').send({ token: 't', outcome: 'approve' });
    expect(res.status).toBe(200);
  });

  test('a valid X-Orbital-Auth wins even when Basic was also stamped and the Origin is foreign', async () => {
    process.env.ORBITAL_API_AUTH_TOKEN = 'proxy-token';
    await boot('basic');
    const res = await request(app.getHttpServer()).post(PATH).set('X-Orbital-Auth', 'proxy-token').set('Origin', 'https://evil.example').send({ token: 't', outcome: 'approve' });
    expect(res.status).toBe(200);
  });
});
