import { describe, test, expect, beforeEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ScanController, ORCHESTRATOR_CLIENT, type OrchestratorClient } from './scan.controller.js';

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
