import { describe, test, expect, vi, afterEach } from 'vitest';
import {
  fetchVerdicts,
  fetchVerdictById,
  applyVerdict,
  respondToApproval,
  respondToApplyApproval,
  sendFeedback,
  fetchFeedbackFor,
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

  // ---------------------------------------------------------------------------
  // REM-FIX cycle 9, Fix 2 (HIGH): a non-ok response whose body isn't valid JSON (e.g. an
  // infrastructure-level 502/503/504 from a proxy in front of `server`, returning an HTML error
  // page or a truncated body instead of {error} JSON) must not throw out of applyVerdict() /
  // respondToApplyApproval() -- both are documented "never throws" and callers await them with
  // no try/catch of their own, so an uncaught rejection here would leave applyInFlight/
  // respondInFlight stuck true forever.
  // ---------------------------------------------------------------------------

  test('applyVerdict() returns undefined (not a thrown rejection) when a non-ok response body is not valid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON at position 0');
        },
      }),
    );
    const result = await applyVerdict('VRD-1');
    expect(result).toBeUndefined();
  });

  test('respondToApplyApproval() returns undefined (not a thrown rejection) when a non-ok response body is not valid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON at position 0');
        },
      }),
    );
    const result = await respondToApplyApproval('VRD-1', 'APR-1', 'approve', 'code-1');
    expect(result).toBeUndefined();
  });
});

describe('fetchMeta', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('returns only well-formed fields', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ clusterName: 'c', flavour: 3, nodes: 2 }), { status: 200 })));
    const { fetchMeta } = await import('./api-client.js');
    expect(await fetchMeta()).toEqual({ clusterName: 'c', nodes: 2 });
  });

  test('passes the remediation flag through only as a strict boolean', async () => {
    const { fetchMeta } = await import('./api-client.js');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ remediation: { enabled: true } }), { status: 200 })));
    expect(await fetchMeta()).toEqual({ remediation: { enabled: true } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ remediation: { enabled: 'true' } }), { status: 200 })));
    expect(await fetchMeta()).toEqual({ remediation: { enabled: false } });
  });

  test('returns an empty object on HTTP error or network failure instead of throwing', async () => {
    const { fetchMeta } = await import('./api-client.js');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 500 })));
    expect(await fetchMeta()).toEqual({});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    expect(await fetchMeta()).toEqual({});
  });
});

describe('fetchScope and fetchInventory(namespace)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('fetchScope returns the mode and string namespaces, undefined on a malformed or failed answer', async () => {
    const { fetchScope } = await import('./api-client.js');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ mode: 'all', namespaces: ['a', 3, 'b'] }), { status: 200 })));
    expect(await fetchScope()).toEqual({ mode: 'all', namespaces: ['a', 'b'] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ mode: 'all' }), { status: 200 })));
    expect(await fetchScope()).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 502 })));
    expect(await fetchScope()).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    expect(await fetchScope()).toBeUndefined();
  });

  test('fetchScope passes the truncation flag and total through only when the server sent them', async () => {
    const { fetchScope } = await import('./api-client.js');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ mode: 'all', namespaces: ['a'], truncated: true, total: 700 }), { status: 200 })));
    expect(await fetchScope()).toEqual({ mode: 'all', namespaces: ['a'], truncated: true, total: 700 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ mode: 'all', namespaces: ['a'], truncated: 'yes', total: 'x' }), { status: 200 })));
    expect(await fetchScope()).toEqual({ mode: 'all', namespaces: ['a'] });
  });

  test('fetchInventory asks for the given namespace, URL-encoded, and for the default when none is given', async () => {
    const { fetchInventory } = await import('./api-client.js');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ namespace: 'team-b' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchInventory('team-b');
    await fetchInventory();
    await fetchInventory('a&b');
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/resources?namespace=team-b', '/api/resources', '/api/resources?namespace=a%26b']);
  });
});

describe('fetchHealth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('returns the apiServer field, undefined on a malformed answer, an HTTP error or a network failure', async () => {
    const { fetchHealth } = await import('./api-client.js');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ok', apiServer: { state: 'unreachable', checkedAt: null, hint: 'h' } }), { status: 200 })));
    expect(await fetchHealth()).toEqual({ apiServer: { state: 'unreachable', checkedAt: null, hint: 'h' } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 })));
    expect(await fetchHealth()).toEqual({});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ apiServer: { state: 'weird' } }), { status: 200 })));
    expect(await fetchHealth()).toEqual({});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 500 })));
    expect(await fetchHealth()).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    expect(await fetchHealth()).toBeUndefined();
  });
});

describe('cluster-aware calls (ADR 0013)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const summary = (over: Record<string, unknown> = {}) => ({
    id: 'remote-b', displayName: 'Remote B', kind: 'remote', state: 'unreachable', namespaces: ['orbital-evals'],
    message: 'No answer from the API server (network path, firewall, or Tailscale ACL).', lastCheckedAt: null, lastOkAt: null,
    consecutiveFailures: 2, nextAttemptAt: null, tokenExpiresAt: '2027-01-06T10:00:00.000Z', ...over,
  });

  test('fetchClusters keeps well-formed entries, drops garbage and never throws', async () => {
    const { fetchClusters } = await import('./api-client.js');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([
      summary(), { id: 5 }, null, summary({ id: 'Bad Id' }), summary({ id: 'x', state: 'weird' }),
    ]), { status: 200 })));
    expect((await fetchClusters()).map((c) => c.id)).toEqual(['remote-b']);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    expect(await fetchClusters()).toEqual([]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 500 })));
    expect(await fetchClusters()).toEqual([]);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    expect(await fetchClusters()).toEqual([]);
  });

  test('fetchInventory(namespace, cluster) adds the cluster only when given; the no-arg call is unchanged', async () => {
    const { fetchInventory } = await import('./api-client.js');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ namespace: 'b' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchInventory();
    await fetchInventory('b', 'remote-b');
    await fetchInventory(undefined, 'remote-b');
    await fetchInventory('b', 'local');
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      '/api/resources', '/api/resources?namespace=b&cluster=remote-b', '/api/resources?cluster=remote-b', '/api/resources?namespace=b',
    ]);
  });

  test('inventoryFailure tells a remote timeout (504 cluster-timeout) from any other failure, and clears on success', async () => {
    const { fetchInventory, inventoryFailure } = await import('./api-client.js');
    const timeout = new Response(JSON.stringify({ error: 'cluster-timeout', message: 'The remote cluster did not answer in time.' }), { status: 504 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(timeout));
    expect(await fetchInventory(undefined, 'remote-b')).toBeUndefined();
    expect(inventoryFailure('remote-b')).toBe('timeout');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'cluster-unavailable' }), { status: 502 })));
    await fetchInventory(undefined, 'remote-b');
    expect(inventoryFailure('remote-b')).toBe('unavailable');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await fetchInventory();
    expect(inventoryFailure()).toBe('unavailable');
    expect(inventoryFailure('local')).toBe('unavailable');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ pods: [] }), { status: 200 })));
    await fetchInventory(undefined, 'remote-b');
    expect(inventoryFailure('remote-b')).toBeUndefined();
  });

  test('fetchClusters keeps the configError sentence of the local entry', async () => {
    const { fetchClusters } = await import('./api-client.js');
    const local = { id: 'local', displayName: 'This cluster', kind: 'in-cluster', state: 'local', namespaces: [], message: null };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([{ ...local, configError: 'Remote clusters are not loaded.' }]), { status: 200 })));
    expect((await fetchClusters())[0]!.configError).toBe('Remote clusters are not loaded.');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([local]), { status: 200 })));
    expect((await fetchClusters())[0]).not.toHaveProperty('configError');
  });

  test('fetchScope(cluster) and requestScan(orbits, cluster) pass the cluster only for a remote one', async () => {
    const { fetchScope, requestScan } = await import('./api-client.js');
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ mode: 'list', namespaces: ['b'], orbits: [] }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchScope('remote-b');
    await fetchScope();
    await requestScan(['network'], 'remote-b');
    await requestScan(undefined, 'local');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/scope?cluster=remote-b');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/scope');
    expect(JSON.parse((fetchMock.mock.calls[2]![1] as RequestInit).body as string)).toEqual({ orbits: ['network'], cluster: 'remote-b' });
    expect(JSON.parse((fetchMock.mock.calls[3]![1] as RequestInit).body as string)).toEqual({});
  });
  test('sendFeedback() POSTs the rating with a trimmed note', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendFeedback('VRD-1', 'useful', '  spot on  ');
    expect(result).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/feedback');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ verdictId: 'VRD-1', rating: 'useful', note: 'spot on' });
  });

  test('sendFeedback() leaves out an empty note', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    await sendFeedback('VRD-1', 'wrong', '   ');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ verdictId: 'VRD-1', rating: 'wrong' });
  });

  test('sendFeedback() explains a 401 as the missing login', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const result = await sendFeedback('VRD-1', 'not-useful');
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toMatch(/server\.readAuth/);
  });

  test('sendFeedback() never throws when the network fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const result = await sendFeedback('VRD-1', 'useful');
    expect(result.ok).toBe(false);
  });

  test('fetchFeedbackFor() returns the entry for that verdict only', async () => {
    const entries = [
      { verdictId: 'VRD-2', rating: 'wrong', at: '2026-11-20T10:00:00.000Z' },
      { verdictId: 'VRD-1', rating: 'useful', at: '2026-11-20T09:00:00.000Z' },
    ];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => entries }));
    expect(await fetchFeedbackFor('VRD-1')).toEqual(entries[1]);
    expect(await fetchFeedbackFor('VRD-9')).toBeUndefined();
  });

  test('fetchFeedbackFor() returns undefined on an error status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }));
    expect(await fetchFeedbackFor('VRD-1')).toBeUndefined();
  });
});
