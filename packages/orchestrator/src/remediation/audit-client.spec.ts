import { describe, test, expect, vi } from 'vitest';
import type { AuditEntryInput } from '@orbital/core';
import { RemoteAuditAppender } from './audit-client.js';

function fakeInput(): AuditEntryInput {
  return {
    timestamp: '2026-01-01T00:00:00Z', actor: 'orbital-remediation-executor',
    tool: 'remediation.requested', args: {}, decision: 'require_approval',
  };
}

describe('RemoteAuditAppender', () => {
  test('POSTs the input as JSON to `${baseUrl}/internal/audit-events` and resolves on a 2xx response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ seq: 1 }) });
    const appender = new RemoteAuditAppender('http://orchestrator-svc:9091', fetchImpl);
    const input = fakeInput();

    await appender.append(input);

    expect(fetchImpl).toHaveBeenCalledWith(
      'http://orchestrator-svc:9091/internal/audit-events',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'content-type': 'application/json' }),
        body: JSON.stringify(input),
      }),
    );
  });

  test('throws on a non-2xx response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });
    const appender = new RemoteAuditAppender('http://orchestrator-svc:9091', fetchImpl);

    await expect(appender.append(fakeInput())).rejects.toThrow(/400/);
  });

  test('throws on a network failure (fetch rejects)', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const appender = new RemoteAuditAppender('http://orchestrator-svc:9091', fetchImpl);

    await expect(appender.append(fakeInput())).rejects.toThrow('fetch failed');
  });
});
