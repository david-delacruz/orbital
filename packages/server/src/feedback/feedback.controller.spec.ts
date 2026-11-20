import { describe, test, expect, beforeEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { VerdictStoreService } from '../verdict-store.service.js';
import { FEEDBACK_CLIENT, FeedbackController, type FeedbackClient } from './feedback.controller.js';

const verdict = {
  id: 'VRD-1', title: 'checkout crash-loops after an image change', severity: 'HIGH', status: 'Open', confidence: 0.8,
  issuedAt: '2026-11-20T09:00:00.000Z', whatHappened: 'The new image exits on start.', affectedAsset: { kind: 'Deployment', name: 'checkout' },
  recommendation: { summary: 'Roll back to busybox:1.35' }, evidence: [{ secretish: 'not exported' }],
};

describe('FeedbackController', () => {
  let app: INestApplication;
  const client = { list: vi.fn(), add: vi.fn() } satisfies FeedbackClient;
  const store = { getById: vi.fn((id: string) => (id === 'VRD-1' ? verdict : undefined)) };

  beforeEach(async () => {
    client.list.mockReset();
    client.add.mockReset();
    const mod = await Test.createTestingModule({
      controllers: [FeedbackController],
      providers: [{ provide: FEEDBACK_CLIENT, useValue: client }, { provide: VerdictStoreService, useValue: store }],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  test('POST stores a rating for a known verdict through the orchestrator', async () => {
    const entry = { verdictId: 'VRD-1', rating: 'useful', at: '2026-11-20T10:00:00.000Z' };
    client.add.mockResolvedValue({ status: 200, body: entry });
    const res = await request(app.getHttpServer()).post('/api/feedback').send({ verdictId: 'VRD-1', rating: 'useful' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual(entry);
    expect(client.add).toHaveBeenCalledWith({ verdictId: 'VRD-1', rating: 'useful' });
  });

  test('POST refuses an invalid body (400) and an unknown verdict (404) before reaching the orchestrator', async () => {
    const http = request(app.getHttpServer());
    expect((await http.post('/api/feedback').send({ verdictId: 'VRD-1', rating: 'meh' })).status).toBe(400);
    expect((await http.post('/api/feedback').send({ verdictId: 'VRD-1', rating: 'useful', admin: true })).status).toBe(400);
    expect((await http.post('/api/feedback').send({ verdictId: 'VRD-9', rating: 'useful' })).status).toBe(404);
    expect(client.add).not.toHaveBeenCalled();
  });

  test('an orchestrator failure is a 502, not a silent success', async () => {
    client.add.mockResolvedValue({ status: 500, body: { error: 'feedback_not_saved' } });
    expect((await request(app.getHttpServer()).post('/api/feedback').send({ verdictId: 'VRD-1', rating: 'wrong' })).status).toBe(502);
    client.add.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:9091'));
    const res = await request(app.getHttpServer()).post('/api/feedback').send({ verdictId: 'VRD-1', rating: 'wrong' });
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
  });

  test('GET lists the latest rating per verdict', async () => {
    client.list.mockResolvedValue({ status: 200, body: { all: [
      { verdictId: 'VRD-1', rating: 'useful', at: '2026-11-20T10:00:00.000Z' },
      { verdictId: 'VRD-1', rating: 'wrong', at: '2026-11-20T11:00:00.000Z' },
    ] } });
    const res = await request(app.getHttpServer()).get('/api/feedback');
    expect(res.body).toEqual([{ verdictId: 'VRD-1', rating: 'wrong', at: '2026-11-20T11:00:00.000Z' }]);
  });

  test('GET export is a download with every rating and a summary (no evidence) of each rated verdict still in the log', async () => {
    client.list.mockResolvedValue({ status: 200, body: { all: [
      { verdictId: 'VRD-1', rating: 'wrong', note: 'that is a batch job', at: '2026-11-20T11:00:00.000Z' },
      { verdictId: 'VRD-gone', rating: 'useful', at: '2026-11-20T09:00:00.000Z' },
    ] } });
    const res = await request(app.getHttpServer()).get('/api/feedback/export');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="orbital-feedback.json"');
    expect(res.body.kind).toBe('orbital-feedback-export');
    expect(res.body.feedback).toHaveLength(2);
    expect(res.body.verdicts.map((v: { id: string }) => v.id)).toEqual(['VRD-1']);
    expect(res.body.verdicts[0].recommendation).toEqual({ summary: 'Roll back to busybox:1.35' });
    expect(JSON.stringify(res.body)).not.toContain('not exported');
  });
});
