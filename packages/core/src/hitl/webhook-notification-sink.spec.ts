// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/hitl/src/webhook-notification-sink.spec.ts
/**
 * packages/hitl/src/webhook-notification-sink.spec.ts
 *
 * Mocks/intercepts the outbound HTTP call — no real network call is made.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { WebhookNotificationSink } from './webhook-notification-sink';
import type { ApprovalRequest } from './types';

describe('WebhookNotificationSink', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('constructor validation', () => {
    it('rejects a malformed URL', () => {
      expect(() => new WebhookNotificationSink({ url: 'not a url' })).toThrow(
        /invalid webhook URL/
      );
    });

    it('rejects non-http(s) protocols (defense-in-depth against a config mistake)', () => {
      expect(() => new WebhookNotificationSink({ url: 'file:///etc/passwd' })).toThrow(
        /must use http or https/
      );
      expect(() => new WebhookNotificationSink({ url: 'ftp://example.com/hook' })).toThrow(
        /must use http or https/
      );
    });

    it('accepts http and https URLs', () => {
      expect(() => new WebhookNotificationSink({ url: 'http://localhost:9999/hook' })).not.toThrow();
      expect(() => new WebhookNotificationSink({ url: 'https://example.com/hook' })).not.toThrow();
    });
  });

  describe('notify()', () => {
    const sampleRequest: ApprovalRequest & { callbackToken: string } = {
      id: 'req-1',
      decision: { tool: 'delete_prod_db', threatId: 'T-003', args: { path: '/prod' } },
      timeoutMs: 30000,
      callbackToken: 'tok-abc',
    };

    it('POSTs the request payload as JSON, with Content-Type and configured extra headers, without a real network call', async () => {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok', { status: 200 }));
      global.fetch = fetchMock as unknown as typeof fetch;

      const sink = new WebhookNotificationSink({
        url: 'https://example.com/hook',
        headers: { 'X-Auth': 'secret-token' },
      });

      await sink.notify(sampleRequest);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://example.com/hook');
      expect(init.method).toBe('POST');
      const headers = init.headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/json');
      expect(headers['X-Auth']).toBe('secret-token');

      // Payload is the RAW request verbatim — not a summary/derived description.
      expect(JSON.parse(init.body as string)).toEqual(sampleRequest);
    });

    it('propagates a non-2xx response as a rejected promise (does not swallow the failure)', async () => {
      const fetchMock = vi.fn(async () => new Response('server error', { status: 500 }));
      global.fetch = fetchMock as unknown as typeof fetch;

      const sink = new WebhookNotificationSink({ url: 'https://example.com/hook' });

      await expect(sink.notify(sampleRequest)).rejects.toThrow(/non-2xx status 500/);
    });

    it('propagates a network failure (fetch rejecting) as a rejected promise', async () => {
      const fetchMock = vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const sink = new WebhookNotificationSink({ url: 'https://example.com/hook' });

      await expect(sink.notify(sampleRequest)).rejects.toThrow('ECONNREFUSED');
    });
  });
});
