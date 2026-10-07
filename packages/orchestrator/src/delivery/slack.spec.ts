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

  test('escapes Slack mrkdwn control characters in cluster-sourced title/whatHappened', async () => {
    handle = await startFakeSlackStub();
    const verdict: Verdict = {
      ...VERDICT,
      title: 'Alert <!channel> & <https://evil.example|click>',
      whatHappened: 'Pod crashed <here> & burned',
    };
    const result = await deliverToSlack(verdict, { webhookUrl: handle.url });
    expect(result).toEqual({ ok: true });
    const text = handle.received[0].text;
    expect(text).toContain('&lt;!channel&gt; &amp; &lt;https://evil.example|click&gt;');
    expect(text).toContain('Pod crashed &lt;here&gt; &amp; burned');
    expect(text).not.toContain('<!channel>');
    expect(text).not.toContain('<https://evil.example|click>');
    expect(text).not.toContain('<here>');
  });
});

describe('deliverToSlack cluster line (ADR 0013 D15)', () => {
  let handle: FakeSlackStubHandle;
  afterEach(async () => {
    await handle?.close();
  });

  test('a remote verdict names its cluster on its own line, escaped', async () => {
    handle = await startFakeSlackStub();
    await deliverToSlack({ ...VERDICT, cluster: 'remote-b' }, { webhookUrl: handle.url });
    expect(handle.received[0].text).toContain('\nCluster: remote-b');
    expect(handle.received[0].text).toBe('*[HIGH] Crash loop*\nPod crashed.\nCluster: remote-b\n(no UI configured) verdict id: VRD-1');
  });

  test('a local verdict renders byte-for-byte as before', async () => {
    handle = await startFakeSlackStub();
    await deliverToSlack(VERDICT, { webhookUrl: handle.url });
    expect(handle.received[0].text).toBe('*[HIGH] Crash loop*\nPod crashed.\n(no UI configured) verdict id: VRD-1');
  });

  test('the cluster id is escaped like any other Slack text', async () => {
    handle = await startFakeSlackStub();
    await deliverToSlack({ ...VERDICT, cluster: 'a<b' as never }, { webhookUrl: handle.url });
    expect(handle.received[0].text).toContain('Cluster: a&lt;b');
  });
});
