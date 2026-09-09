import { describe, test, expect, beforeEach } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Verdict } from '@orbital/core';
import { VerdictsController } from './verdicts.controller.js';
import { VerdictStoreService } from '../verdict-store.service.js';

function makeVerdict(id: string): Verdict {
  return {
    id, severity: 'HIGH', confidence: 0.8, confidenceRationale: 'test',
    status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 'test', whatHappened: 'test',
    timeline: [], evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 1, costEur: 0.01, steps: [] },
    relatedVerdicts: [],
  };
}

describe('VerdictsController', () => {
  let app: INestApplication;
  const fakeStore = {
    list: () => [makeVerdict('VRD-2'), makeVerdict('VRD-1')],
    getById: (id: string) => (id === 'VRD-1' ? makeVerdict('VRD-1') : undefined),
  };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VerdictsController],
      providers: [{ provide: VerdictStoreService, useValue: fakeStore }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  test('GET /api/verdicts returns the store\'s list, newest-first', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts');
    expect(res.status).toBe(200);
    expect(res.body.map((v: Verdict) => v.id)).toEqual(['VRD-2', 'VRD-1']);
  });

  test('GET /api/verdicts/:id returns the matching verdict', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts/VRD-1');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('VRD-1');
  });

  test('GET /api/verdicts/:id for an unknown id returns 404 with no verdict data', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.id).toBeUndefined();
  });
});
