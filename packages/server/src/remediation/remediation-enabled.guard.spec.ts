import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ApplyController } from '../verdicts/apply.controller.js';
import { ApprovalsController } from '../approvals/approvals.controller.js';
import { VerdictStoreService } from '../verdict-store.service.js';
import { isRemediationEnabled } from './remediation-enabled.js';

const DISABLED_BODY = { error: 'remediation_disabled', message: 'Remediation is not installed (remediation.enabled=false).' };

describe('RemediationEnabledGuard on the remediation routes', () => {
  let app: INestApplication;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const fakeStore = { getById: () => undefined };

  beforeEach(async () => {
    delete process.env.ORBITAL_REMEDIATION_ENABLED;
    process.env.ORBITAL_REMEDIATION_BASE_URL = 'http://remediation-executor.internal';
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    const moduleRef = await Test.createTestingModule({
      controllers: [ApplyController, ApprovalsController],
      providers: [{ provide: VerdictStoreService, useValue: fakeStore }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    fetchSpy.mockRestore();
    delete process.env.ORBITAL_REMEDIATION_ENABLED;
  });

  test('env unset: apply answers 404 remediation_disabled and never calls fetch', async () => {
    const res = await request(app.getHttpServer()).post('/api/verdicts/VRD-1/apply');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject(DISABLED_BODY);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('every remediation route is 404 when disabled', async () => {
    const server = app.getHttpServer();
    for (const res of [
      await request(server).post('/api/verdicts/VRD-1/apply/respond').send({}),
      await request(server).get('/api/approvals/x/confirm'),
      await request(server).post('/api/approvals/x/respond').send({}),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject(DISABLED_BODY);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('only the exact string "true" enables it (TRUE and 1 stay disabled)', async () => {
    for (const value of ['TRUE', '1', 'yes', '']) {
      process.env.ORBITAL_REMEDIATION_ENABLED = value;
      expect((await request(app.getHttpServer()).post('/api/verdicts/VRD-1/apply')).status).toBe(404);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('env "true": the routes are reachable again (the approval confirm page renders)', async () => {
    process.env.ORBITAL_REMEDIATION_ENABLED = 'true';
    const res = await request(app.getHttpServer()).get('/api/approvals/apr-1/confirm?token=t');
    expect(res.status).toBe(200);
    expect(res.text).toContain('apr-1');
  });

  test('env "true": a missing verdict yields the existing 404 verdict-not-found, not remediation_disabled', async () => {
    process.env.ORBITAL_REMEDIATION_ENABLED = 'true';
    const res = await request(app.getHttpServer()).post('/api/verdicts/VRD-1/apply');
    expect(res.status).toBe(404);
    expect(res.body.error).not.toBe('remediation_disabled');
  });
});

describe('isRemediationEnabled', () => {
  test('is true only for the exact string "true"', () => {
    expect(isRemediationEnabled({ ORBITAL_REMEDIATION_ENABLED: 'true' })).toBe(true);
    expect(isRemediationEnabled({})).toBe(false);
    expect(isRemediationEnabled({ ORBITAL_REMEDIATION_ENABLED: 'TRUE' })).toBe(false);
    expect(isRemediationEnabled({ ORBITAL_REMEDIATION_ENABLED: 'false' })).toBe(false);
  });
});
