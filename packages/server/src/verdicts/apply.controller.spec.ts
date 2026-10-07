import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Verdict, RemediationAction } from '@orbital/core';
import { ApplyController } from './apply.controller.js';
import { VerdictStoreService } from '../verdict-store.service.js';

const remediationAction: RemediationAction = {
  type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: 'bad-binding',
};

function makeVerdict(id: string, overrides: Partial<Verdict> = {}): Verdict {
  return {
    id, severity: 'HIGH', confidence: 0.8, confidenceRationale: 'test',
    status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 'test', whatHappened: 'test',
    timeline: [], evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 1, costEur: 0.01, steps: [] },
    relatedVerdicts: [],
    ...overrides,
  };
}

describe('ApplyController', () => {
  let app: INestApplication;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const fakeStore = {
    getById: (id: string) =>
      id === 'VRD-1' ? makeVerdict('VRD-1', { remediationAction })
        : id === 'VRD-REMOTE' ? makeVerdict('VRD-REMOTE', { remediationAction, cluster: 'remote-b' }) // even a hand-edited log line must not apply
        : id === 'VRD-REMOTE-NOACT' ? makeVerdict('VRD-REMOTE-NOACT', { cluster: 'remote-b' })
        : id === 'VRD-NO-ACTION' ? makeVerdict('VRD-NO-ACTION') : undefined,
  };

  beforeEach(async () => {
    process.env.ORBITAL_REMEDIATION_BASE_URL = 'http://remediation-executor.internal';
    process.env.ORBITAL_REMEDIATION_ENABLED = 'true';
    const moduleRef = await Test.createTestingModule({
      controllers: [ApplyController],
      providers: [{ provide: VerdictStoreService, useValue: fakeStore }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    fetchSpy?.mockRestore();
    delete process.env.ORBITAL_REMEDIATION_ENABLED;
  });

  describe('remote verdicts (ADR 0013 D14, second layer)', () => {
    test.each(['VRD-REMOTE', 'VRD-REMOTE-NOACT'])('POST apply on %s is 409 remote_cluster_verdict and never reaches the executor', async (id) => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      const res = await request(app.getHttpServer()).post(`/api/verdicts/${id}/apply`);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: 'remote_cluster_verdict', message: 'Remediation is only available for the cluster Orbital runs in.' });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('POST apply/respond on a remote verdict is 409 before any body validation or proxying', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      const res = await request(app.getHttpServer()).post('/api/verdicts/VRD-REMOTE/apply/respond').send({ outcome: 'approve', confirmationCode: 'c' });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('remote_cluster_verdict');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('a local verdict (cluster "local" or absent) still applies', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ approvalId: 'a' }), { status: 202 }));
      expect((await request(app.getHttpServer()).post('/api/verdicts/VRD-1/apply')).status).toBe(202);
    });
  });

  describe('POST /api/verdicts/:id/apply', () => {
    test('relays a 202 with the upstream approvalId and confirmationCode', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ approvalId: 'apr-1', confirmationCode: 'code-1' }), { status: 202 }),
      );

      const res = await request(app.getHttpServer()).post('/api/verdicts/VRD-1/apply');

      expect(res.status).toBe(202);
      expect(res.body).toEqual({ approvalId: 'apr-1', confirmationCode: 'code-1' });
      expect(fetchSpy).toHaveBeenCalledWith(
        'http://remediation-executor.internal/apply',
        expect.objectContaining({ method: 'POST' }),
      );
      const [, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(options.body as string)).toEqual({ verdict: makeVerdict('VRD-1', { remediationAction }) });
    });

    test('returns 404 when the verdict does not exist', async () => {
      const res = await request(app.getHttpServer()).post('/api/verdicts/does-not-exist/apply');
      expect(res.status).toBe(404);
    });

    test('returns 400 when the verdict has no remediationAction', async () => {
      const res = await request(app.getHttpServer()).post('/api/verdicts/VRD-NO-ACTION/apply');
      expect(res.status).toBe(400);
    });

    test('returns 502 with a diagnostic body when the proxy fetch to remediation-executor rejects (network failure)', async () => {
      fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(Object.assign(new TypeError('fetch failed'), {
          cause: new Error('getaddrinfo ENOTFOUND remediation-executor.internal'),
        }));

      const res = await request(app.getHttpServer()).post('/api/verdicts/VRD-1/apply');

      expect(res.status).toBe(502);
      expect(res.body).toEqual({
        error: 'remediation_executor_unreachable',
        detail: expect.stringContaining('ENOTFOUND'),
      });
    });
  });

  describe('POST /api/verdicts/:id/apply/respond', () => {
    test('relays a 200 on approve, proxying the confirmationCode unchanged and NO token/callbackToken field', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: true }), { status: 200 }),
      );

      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-1/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'approve', by: 'alice', confirmationCode: 'secret-code' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ accepted: true });
      const [url, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://remediation-executor.internal/apply/apr-1/resolve');
      const proxiedBody = JSON.parse(options.body as string);
      expect(proxiedBody).toEqual({ outcome: 'approve', by: 'alice', confirmationCode: 'secret-code' });
      expect(proxiedBody.token).toBeUndefined();
      expect(proxiedBody.callbackToken).toBeUndefined();
    });

    test('relays a 200 on reject', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: true }), { status: 200 }),
      );

      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-1/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'reject', confirmationCode: 'secret-code' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ accepted: true });
    });

    test('returns 404 when the verdict does not exist', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/verdicts/does-not-exist/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'approve', confirmationCode: 'secret-code' });
      expect(res.status).toBe(404);
    });

    test('returns 400 when the verdict has no remediationAction', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-NO-ACTION/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'approve', confirmationCode: 'secret-code' });
      expect(res.status).toBe(400);
    });

    test('returns 400 for an invalid outcome', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-1/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'maybe', confirmationCode: 'secret-code' });
      expect(res.status).toBe(400);
    });

    test('returns 400 when confirmationCode is missing, never reaching the proxy fetch', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');

      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-1/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'approve' });

      expect(res.status).toBe(400);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('relays a 409 verbatim when remediation-executor reports already_resolved_or_unknown', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'already_resolved_or_unknown' }), { status: 409 }),
      );

      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-1/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'approve', confirmationCode: 'secret-code' });

      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'already_resolved_or_unknown' });
    });

    test('relays a 403 verbatim when remediation-executor reports an invalid confirmationCode', async () => {
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'invalid_confirmation_code' }), { status: 403 }),
      );

      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-1/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'approve', confirmationCode: 'wrong-code' });

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'invalid_confirmation_code' });
      const [, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(options.body as string).confirmationCode).toBe('wrong-code');
    });

    // ---------------------------------------------------------------------------
    // REM-FIX HIGH (cycle 5): an unguarded fetch() rejection (DNS failure, ECONNREFUSED
    // because remediation-executor isn't up, AbortSignal.timeout firing) currently propagates
    // uncaught out of the async controller method, and Nest's default exception filter turns it
    // into a generic 500. The browser needs to distinguish "remediation-executor is
    // unreachable" from "server has a bug".
    // ---------------------------------------------------------------------------

    test('returns 502 with a diagnostic body when the proxy fetch to remediation-executor rejects (network failure)', async () => {
      fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(Object.assign(new TypeError('fetch failed'), {
          cause: new Error('connect ECONNREFUSED 127.0.0.1:1'),
        }));

      const res = await request(app.getHttpServer())
        .post('/api/verdicts/VRD-1/apply/respond')
        .send({ approvalId: 'apr-1', outcome: 'approve', confirmationCode: 'secret-code' });

      expect(res.status).toBe(502);
      expect(res.body).toEqual({
        error: 'remediation_executor_unreachable',
        detail: expect.stringContaining('ECONNREFUSED'),
      });
    });
  });
});
