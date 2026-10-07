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
