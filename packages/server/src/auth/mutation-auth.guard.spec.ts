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
