import { describe, test, expect, vi, afterEach } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ApprovalBroker, AuditAppender, AuditEntry, AuditEntryInput, Verdict } from '@orbital/core';
import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import { ResolutionChannelTracker, ConfirmationCodeStore } from './custody-store.js';
import { createRemediationHttpServer, type CustodySink } from './http-server.js';

function fakeVerdict(withRemediation = true): Verdict {
  return {
    id: 'VRD-1', severity: 'HIGH', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: 't', whatHappened: '', timeline: [], evidence: [],
    checked: [], recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: { namespace: 'ns1', pod: 'p' }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
    ...(withRemediation
      ? { remediationAction: { type: 'DeleteResource', resourceKind: 'RoleBinding' as const, name: 'evil', namespace: 'ns1' } }
      : {}),
  };
}

function fakeAuditAppender(): AuditAppender {
  return {
    append: vi.fn(async (input: AuditEntryInput): Promise<AuditEntry> => ({ ...input, seq: 1, hash: 'h', prevHash: 'p' })),
  };
}

async function startServer(overrides: {
  broker?: Partial<ApprovalBroker>;
  custodySink?: Partial<CustodySink>;
  resolutionChannels?: ResolutionChannelTracker;
  confirmationCodes?: ConfirmationCodeStore;
} = {}): Promise<{ server: Server; baseUrl: string; broker: ApprovalBroker; custodySink: CustodySink }> {
  const broker: ApprovalBroker = {
    request: vi.fn().mockReturnValue(new Promise(() => {})), // never resolves in these HTTP-layer tests
    respond: vi.fn().mockReturnValue(true),
    isPending: vi.fn().mockReturnValue(true),
    ...overrides.broker,
  };
  const custodySink: CustodySink = {
    take: vi.fn().mockReturnValue('captured-token-abc'),
    discard: vi.fn(),
    ...overrides.custodySink,
  };
  const resolutionChannels = overrides.resolutionChannels ?? new ResolutionChannelTracker();
  const confirmationCodes = overrides.confirmationCodes ?? new ConfirmationCodeStore();
  const rbac = {} as unknown as RbacAuthorizationV1Api;

  const server = createRemediationHttpServer({
    broker, auditAppender: fakeAuditAppender(), rbac, now: () => '2026-01-01T00:00:00Z',
    resolutionChannels, confirmationCodes, custodySink,
  });

  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, baseUrl: `http://localhost:${port}`, broker, custodySink };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('createRemediationHttpServer', () => {
  let servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.map(closeServer));
    servers = [];
  });

  test('POST /apply -> 202 with {approvalId, confirmationCode}, confirmationCode a 64-char hex string', async () => {
    const { server, baseUrl } = await startServer();
    servers.push(server);

    const res = await fetch(`${baseUrl}/apply`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: fakeVerdict() }),
    });

    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.approvalId).toBeDefined();
    expect(body.confirmationCode).toMatch(/^[0-9a-f]{64}$/);
  });

  test('POST /apply with no remediationAction -> 400', async () => {
    const { server, baseUrl } = await startServer();
    servers.push(server);

    const res = await fetch(`${baseUrl}/apply`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: fakeVerdict(false) }),
    });

    expect(res.status).toBe(400);
  });

  test('POST /apply for a verdict of a remote cluster -> 400 remote_cluster_verdict, broker never called (ADR 0013 D14)', async () => {
    const requestSpy = vi.fn().mockReturnValue(new Promise(() => {}));
    const { server, baseUrl } = await startServer({ broker: { request: requestSpy } });
    servers.push(server);

    // Even a tampered remote verdict that still carries a remediationAction is refused.
    const res = await fetch(`${baseUrl}/apply`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: { ...fakeVerdict(), cluster: 'remote-b' } }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'remote_cluster_verdict' });
    expect(requestSpy).not.toHaveBeenCalled();
  });

  test('POST /apply for a verdict explicitly stamped local is still accepted', async () => {
    const { server, baseUrl } = await startServer();
    servers.push(server);

    const res = await fetch(`${baseUrl}/apply`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: { ...fakeVerdict(), cluster: 'local' } }),
    });

    expect(res.status).toBe(202);
  });

  test('POST /apply with a resourceKind outside the allowed enum -> 400, broker.request never called', async () => {
    const requestSpy = vi.fn().mockReturnValue(new Promise(() => {}));
    const { server, baseUrl } = await startServer({ broker: { request: requestSpy } });
    servers.push(server);
    const verdict = {
      ...fakeVerdict(false),
      remediationAction: { type: 'DeleteResource', resourceKind: 'RoleBindingTypo', name: 'evil', namespace: 'ns1' },
    };

    const res = await fetch(`${baseUrl}/apply`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict }),
    });

    expect(res.status).toBe(400);
    expect(requestSpy).not.toHaveBeenCalled();
  });

  test('POST /apply with a RoleBinding remediationAction missing namespace -> 400, broker.request never called', async () => {
    const requestSpy = vi.fn().mockReturnValue(new Promise(() => {}));
    const { server, baseUrl } = await startServer({ broker: { request: requestSpy } });
    servers.push(server);
    const verdict = {
      ...fakeVerdict(false),
      remediationAction: { type: 'DeleteResource', resourceKind: 'RoleBinding', name: 'evil' },
    };

    const res = await fetch(`${baseUrl}/apply`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict }),
    });

    expect(res.status).toBe(400);
    expect(requestSpy).not.toHaveBeenCalled();
  });

  test('POST /approvals/:id/respond -> records channel "external", calls broker.respond with the exact body fields, 200 on true', async () => {
    const respondSpy = vi.fn().mockReturnValue(true);
    const resolutionChannels = new ResolutionChannelTracker();
    const { server, baseUrl } = await startServer({ broker: { respond: respondSpy }, resolutionChannels });
    servers.push(server);

    const res = await fetch(`${baseUrl}/approvals/approval-1/respond`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callbackToken: 'real-token', outcome: 'approve', by: 'slack-user' }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toBe(true);
    expect(respondSpy).toHaveBeenCalledWith('approval-1', 'real-token', 'approve', 'slack-user', '2026-01-01T00:00:00Z');
    expect(resolutionChannels.take('approval-1')).toBe('external');
  });

  test('POST /approvals/:id/respond -> 409 {error} on broker.respond() false', async () => {
    const { server, baseUrl } = await startServer({ broker: { respond: vi.fn().mockReturnValue(false) } });
    servers.push(server);

    const res = await fetch(`${baseUrl}/approvals/approval-1/respond`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callbackToken: 'wrong', outcome: 'approve', by: 'slack-user' }),
    });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('already_resolved_or_unknown');
  });

  test('POST /apply/:approvalId/resolve with the CORRECT confirmationCode and a captured custody token -> calls broker.respond() with the custody-held token, 200', async () => {
    const confirmationCodes = new ConfirmationCodeStore();
    const code = confirmationCodes.issue('approval-1');
    const respondSpy = vi.fn().mockReturnValue(true);
    const { server, baseUrl } = await startServer({ broker: { respond: respondSpy }, confirmationCodes });
    servers.push(server);

    const res = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'control-room-user', confirmationCode: code }),
    });

    expect(res.status).toBe(200);
    expect(respondSpy).toHaveBeenCalledWith('approval-1', 'captured-token-abc', 'approve', 'control-room-user', '2026-01-01T00:00:00Z');
  });

  test('POST /apply/:approvalId/resolve with a WRONG confirmationCode -> 403, broker.respond() never called, subsequent call with CORRECT code still succeeds', async () => {
    const confirmationCodes = new ConfirmationCodeStore();
    const code = confirmationCodes.issue('approval-1');
    const respondSpy = vi.fn().mockReturnValue(true);
    const { server, baseUrl } = await startServer({ broker: { respond: respondSpy }, confirmationCodes });
    servers.push(server);

    const wrongRes = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'x', confirmationCode: 'totally-wrong-code' }),
    });
    expect(wrongRes.status).toBe(403);
    const wrongBody = await wrongRes.json();
    expect(wrongBody.error).toBe('invalid_confirmation_code');
    expect(respondSpy).not.toHaveBeenCalled();

    const correctRes = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'x', confirmationCode: code }),
    });
    expect(correctRes.status).toBe(200);
    expect(respondSpy).toHaveBeenCalledTimes(1);
  });

  test('POST /apply/:approvalId/resolve with NO confirmationCode in the body -> 403, broker.respond() never called', async () => {
    const confirmationCodes = new ConfirmationCodeStore();
    confirmationCodes.issue('approval-1');
    const respondSpy = vi.fn().mockReturnValue(true);
    const { server, baseUrl } = await startServer({ broker: { respond: respondSpy }, confirmationCodes });
    servers.push(server);

    const res = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'x' }),
    });

    expect(res.status).toBe(403);
    expect(respondSpy).not.toHaveBeenCalled();
  });

  test('POST /apply/:approvalId/resolve called TWICE with the SAME, now-already-consumed correct confirmationCode -> second call gets 403', async () => {
    const confirmationCodes = new ConfirmationCodeStore();
    const code = confirmationCodes.issue('approval-1');
    const { server, baseUrl } = await startServer({ broker: { respond: vi.fn().mockReturnValue(true) }, confirmationCodes });
    servers.push(server);

    const firstRes = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'x', confirmationCode: code }),
    });
    expect(firstRes.status).toBe(200);

    const secondRes = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'x', confirmationCode: code }),
    });
    expect(secondRes.status).toBe(403);
    const secondBody = await secondRes.json();
    expect(secondBody.error).toBe('invalid_confirmation_code');
  });

  test('synthetic race: custodySink.take() called directly first while the confirmationCode is still valid -> /resolve with that code returns 404 {error: no_pending_approval}, and the code IS consumed', async () => {
    const confirmationCodes = new ConfirmationCodeStore();
    const code = confirmationCodes.issue('approval-1');
    const custodySink: CustodySink = { take: vi.fn(), discard: vi.fn() };
    const respondSpy = vi.fn().mockReturnValue(true);
    const { server, baseUrl } = await startServer({
      broker: { respond: respondSpy }, confirmationCodes, custodySink,
    });
    servers.push(server);

    // Simulate an external race (e.g. resolved via Slack a moment earlier): the custody token is
    // already gone by the time /resolve is called.
    (custodySink.take as ReturnType<typeof vi.fn>).mockReturnValue(undefined);

    const res = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'x', confirmationCode: code }),
    });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('no_pending_approval');
    expect(respondSpy).not.toHaveBeenCalled();
    // The code was consumed by this attempt (confirmation-code check passed before the 404).
    expect(confirmationCodes.consumeIfValid('approval-1', code)).toBe(false);
  });

  test('POST /apply/:approvalId/resolve for an approvalId that was never notified (no code ever issued) -> 403 (confirmation-code check fails first, before custody/404 is ever reached)', async () => {
    const confirmationCodes = new ConfirmationCodeStore();
    const custodySink: CustodySink = { take: vi.fn(), discard: vi.fn() };
    const respondSpy = vi.fn().mockReturnValue(true);
    const { server, baseUrl } = await startServer({ broker: { respond: respondSpy }, confirmationCodes, custodySink });
    servers.push(server);

    const res = await fetch(`${baseUrl}/apply/never-notified-approval/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'approve', by: 'x', confirmationCode: 'anything' }),
    });

    expect(res.status).toBe(403);
    expect(custodySink.take).not.toHaveBeenCalled();
    expect(respondSpy).not.toHaveBeenCalled();
  });

  test('POST /apply/:approvalId/resolve with an invalid outcome value -> 400, without touching the confirmation-code or custody store at all', async () => {
    const confirmationCodes = new ConfirmationCodeStore();
    const consumeSpy = vi.spyOn(confirmationCodes, 'consumeIfValid');
    const custodySink: CustodySink = { take: vi.fn(), discard: vi.fn() };
    const { server, baseUrl } = await startServer({ confirmationCodes, custodySink });
    servers.push(server);

    const res = await fetch(`${baseUrl}/apply/approval-1/resolve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'not-a-real-outcome', by: 'x', confirmationCode: 'whatever' }),
    });

    expect(res.status).toBe(400);
    expect(consumeSpy).not.toHaveBeenCalled();
    expect(custodySink.take).not.toHaveBeenCalled();
  });
});
