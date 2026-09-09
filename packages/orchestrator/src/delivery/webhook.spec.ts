import { describe, test, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { deliverToWebhook } from './webhook.js';
import type { Verdict } from '@orbital/core';

const VERDICT: Verdict = {
  id: 'VRD-1',
  severity: 'HIGH',
  confidence: 1,
  confidenceRationale: '',
  status: 'Open',
  issuedAt: '2026-01-01T00:00:00Z',
  title: 'Crash loop',
  whatHappened: 'Pod crashed.',
  timeline: [],
  evidence: [],
  checked: [],
  recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
  affectedAsset: { namespace: 'ns', pod: 'p1' },
  investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
  relatedVerdicts: [],
};

describe('deliverToWebhook', () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  test('POSTs the full verdict JSON, returns ok:true on 2xx', async () => {
    let receivedBody = '';
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        receivedBody = body;
        res.writeHead(200);
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

    const result = await deliverToWebhook(VERDICT, { url });
    expect(result).toEqual({ ok: true });
    expect(JSON.parse(receivedBody).id).toBe('VRD-1');
  });

  test('returns ok:false with an error on network failure', async () => {
    server = createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const result = await deliverToWebhook(VERDICT, { url: 'http://127.0.0.1:1' });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  test('returns ok:false with the status code when the endpoint responds non-2xx', async () => {
    server = createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const result = await deliverToWebhook(VERDICT, {
      url: 'http://127.0.0.1:1',
      fetchImpl: async () => new Response('nope', { status: 503 }),
    });
    expect(result).toEqual({ ok: false, error: 'Webhook responded 503' });
  });
});
