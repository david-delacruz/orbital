import { beforeEach, describe, expect, test } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { StatusController } from './status.controller.js';
import { deriveSetupStatus } from './setup-status.js';
import { VerdictStoreService } from '../verdict-store.service.js';

describe('StatusController', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const setup = deriveSetupStatus({ verdicts: [], ticks: [], nowMs: Date.parse('2026-10-06T09:00:00.000Z'), scheduleIntervalMs: 60_000, namespace: 'apps' });
    const fakeStore = { getOrchestratorHealth: () => ({ degraded: false, lastEntryAt: null, msSinceLastEntry: null, scheduleIntervalMs: 60_000, setup }) };
    const moduleRef = await Test.createTestingModule({
      controllers: [StatusController],
      providers: [{ provide: VerdictStoreService, useValue: fakeStore }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  test('GET /api/status returns the SetupStatus shape with fixed sentences', async () => {
    const res = await request(app.getHttpServer()).get('/api/status');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      state: 'waiting_for_first_scan',
      headline: 'Waiting for the first scan',
      issues: [{ state: 'waiting_for_first_scan' }],
      dailyCap: { reached: false, resumesAt: null },
      generatedAt: '2026-10-06T09:00:00.000Z',
    });
    expect(res.body.orbits.map((o: { orbit: string; status: string }) => `${o.orbit}:${o.status}`)).toEqual([
      'Workloads:pending', 'Network:pending', 'Identity:pending', 'Posture:pending',
    ]);
    expect(res.body.checked).toEqual({ namespace: 'apps', namespaces: null, orbits: 0, checks: 0, resources: {}, lastCheckedAt: null });
  });
});
