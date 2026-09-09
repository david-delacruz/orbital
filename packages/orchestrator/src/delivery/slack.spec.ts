import { describe, test, expect, afterEach } from 'vitest';
import { startFakeSlackStub, type FakeSlackStubHandle } from './fake-slack-stub.js';
import { deliverToSlack } from './slack.js';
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

describe('deliverToSlack', () => {
  let handle: FakeSlackStubHandle;
  afterEach(async () => {
    await handle?.close();
  });

  test('POSTs verdict text and a UI link, returns ok:true on 2xx', async () => {
    handle = await startFakeSlackStub();
    const result = await deliverToSlack(VERDICT, { webhookUrl: handle.url, uiBaseUrl: 'https://ui.example' });
    expect(result).toEqual({ ok: true });
    expect(handle.received[0].text).toContain('Crash loop');
    expect(handle.received[0].text).toContain('https://ui.example/verdicts/VRD-1');
  });

  test('returns ok:false with an error on network failure', async () => {
    const result = await deliverToSlack(VERDICT, { webhookUrl: 'http://127.0.0.1:1' });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  test('returns ok:false with the status code when the endpoint responds non-2xx', async () => {
    const result = await deliverToSlack(VERDICT, {
      webhookUrl: 'http://127.0.0.1:1',
      fetchImpl: async () => new Response('nope', { status: 500 }),
    });
    expect(result).toEqual({ ok: false, error: 'Slack webhook responded 500' });
  });
});
