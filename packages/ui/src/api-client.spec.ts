import { describe, test, expect, vi, afterEach } from 'vitest';
import {
  fetchVerdicts,
  fetchVerdictById,
  applyVerdict,
  respondToApproval,
  respondToApplyApproval,
} from './api-client.js';

describe('api-client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('fetchVerdicts() GETs /api/verdicts and returns the parsed array', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ id: 'VRD-1' }] });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchVerdicts();
    expect(fetchMock).toHaveBeenCalledWith('/api/verdicts');
    expect(result).toEqual([{ id: 'VRD-1' }]);
  });

  test('fetchVerdictById() returns undefined on a 404', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchVerdictById('missing');
    expect(result).toBeUndefined();
  });

  test('applyVerdict() POSTs /api/verdicts/:id/apply and returns the parsed approvalId/confirmationCode', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ approvalId: 'APR-1', confirmationCode: 'code-1' }) });
    vi.stubGlobal('fetch', fetchMock);

    const result = await applyVerdict('VRD-1');

    expect(fetchMock).toHaveBeenCalledWith('/api/verdicts/VRD-1/apply', { method: 'POST' });
    expect(result).toEqual({ approvalId: 'APR-1', confirmationCode: 'code-1' });
  });

  // REM-FIX cycle 8 (MEDIUM): applyVerdict() previously collapsed both a network failure AND a
  // non-2xx HTTP response (which may carry a structured {error, detail} body, e.g. a 502) into
  // the same `undefined` return, unlike its sibling respondToApplyApproval(). Aligned to also
  // return {error: string} | undefined so the caller can distinguish the two failure modes.
  test('applyVerdict() returns {error} parsed from the body on a non-ok response (e.g. a 502 with a structured error)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => ({ error: 'upstream_unavailable' }) }),
    );
    const result = await applyVerdict('VRD-1');
    expect(result).toEqual({ error: 'upstream_unavailable' });
  });

  test('applyVerdict() returns undefined when fetch itself rejects (network failure)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const result = await applyVerdict('VRD-1');
    expect(result).toBeUndefined();
  });

  test('respondToApproval() POSTs /api/approvals/:id/respond with {token, outcome}', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal('fetch', fetchMock);

    const result = await respondToApproval('APR-1', 'tok-abc', 'approve');

    expect(fetchMock).toHaveBeenCalledWith('/api/approvals/APR-1/respond', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'tok-abc', outcome: 'approve' }),
    });
    expect(result).toEqual({ ok: true });
  });

  test('respondToApplyApproval() POSTs /api/verdicts/:id/apply/respond with {approvalId, outcome, confirmationCode} and no callbackToken', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ accepted: true }) });
    vi.stubGlobal('fetch', fetchMock);

    const result = await respondToApplyApproval('VRD-1', 'APR-1', 'approve', 'code-1');

    expect(fetchMock).toHaveBeenCalledWith('/api/verdicts/VRD-1/apply/respond', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId: 'APR-1', outcome: 'approve', confirmationCode: 'code-1' }),
    });
    expect(result).toEqual({ accepted: true });
  });

  test('respondToApplyApproval() returns {error} parsed from the body on a non-2xx response (e.g. 409 already-resolved)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'already_resolved_or_unknown' }) }),
    );
    const result = await respondToApplyApproval('VRD-1', 'APR-1', 'approve', 'code-1');
    expect(result).toEqual({ error: 'already_resolved_or_unknown' });
  });

  test('respondToApplyApproval() returns undefined when fetch itself rejects (network failure)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const result = await respondToApplyApproval('VRD-1', 'APR-1', 'approve', 'code-1');
    expect(result).toBeUndefined();
  });
});
