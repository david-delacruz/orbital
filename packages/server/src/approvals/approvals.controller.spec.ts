import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ApprovalsController } from './approvals.controller.js';

describe('ApprovalsController', () => {
  let app: INestApplication;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    process.env.ORBITAL_REMEDIATION_BASE_URL = 'http://remediation-executor.internal';
    process.env.ORBITAL_REMEDIATION_ENABLED = 'true';
    const moduleRef = await Test.createTestingModule({ controllers: [ApprovalsController] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    fetchSpy?.mockRestore();
    delete process.env.ORBITAL_REMEDIATION_ENABLED;
  });

  describe('GET /api/approvals/:id/confirm', () => {
    test('renders a confirmation page with both buttons and the token embedded', async () => {
      const res = await request(app.getHttpServer()).get('/api/approvals/apr-1/confirm?token=secret-token-123');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('apr-1');
      expect(res.text).toContain('secret-token-123');
      const approveForms = res.text.match(/<form[^>]*>/g) ?? [];
      expect(approveForms).toHaveLength(2);
      expect(res.text).toContain('value="approve"');
      expect(res.text).toContain('value="reject"');
      expect(res.text).toContain('/api/approvals/apr-1/respond');
    });
  });

  describe('POST /api/approvals/:id/respond', () => {
    test('proxies with the exact body shape {callbackToken, outcome, by: "external-approver"}', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: true }), { status: 200 }),
      );

      const res = await request(app.getHttpServer())
        .post('/api/approvals/apr-1/respond')
        .send({ token: 'secret-token-123', outcome: 'approve' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ accepted: true });
      const [url, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://remediation-executor.internal/approvals/apr-1/respond');
      expect(JSON.parse(options.body as string)).toEqual({
        callbackToken: 'secret-token-123', outcome: 'approve', by: 'external-approver',
      });
    });

    test('relays a 409 from remediation-executor verbatim, not swallowed into 200', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'already_resolved_or_unknown' }), { status: 409 }),
      );

      const res = await request(app.getHttpServer())
        .post('/api/approvals/apr-1/respond')
        .send({ token: 'secret-token-123', outcome: 'reject' });

      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'already_resolved_or_unknown' });
    });

    // ---------------------------------------------------------------------------
    // REM-FIX HIGH (cycle 5): an unguarded fetch() rejection currently propagates uncaught,
    // turning into Nest's generic 500. The browser needs to distinguish "remediation-executor
    // is unreachable" from "server has a bug".
    // ---------------------------------------------------------------------------

    test('returns 502 with a diagnostic body when the proxy fetch to remediation-executor rejects (network failure)', async () => {
      fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(Object.assign(new TypeError('fetch failed'), {
          cause: new Error('connect ECONNREFUSED 127.0.0.1:1'),
        }));

      const res = await request(app.getHttpServer())
        .post('/api/approvals/apr-1/respond')
        .send({ token: 'secret-token-123', outcome: 'approve' });

      expect(res.status).toBe(502);
      expect(res.body).toEqual({
        error: 'remediation_executor_unreachable',
        detail: expect.stringContaining('ECONNREFUSED'),
      });
    });
  });
});
