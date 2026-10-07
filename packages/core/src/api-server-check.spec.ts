import { describe, expect, it } from 'vitest';
import {
  ApiServerTimeoutError,
  apiServerHint,
  classifyApiServerError,
  describeApiServerError,
  runApiServerCheck,
} from './api-server-check.js';

describe('classifyApiServerError', () => {
  it('network failures and the internal timeout are unreachable', () => {
    for (const code of ['ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH']) {
      expect(classifyApiServerError({ code })).toBe('unreachable');
    }
    expect(classifyApiServerError(new ApiServerTimeoutError('x'))).toBe('unreachable');
  });

  it('looks one level into a fetch-style cause', () => {
    expect(classifyApiServerError(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))).toBe('unreachable');
  });

  it('a transport failure with no code at all (fetch failed, node-fetch system errors) is unreachable', () => {
    expect(classifyApiServerError(new TypeError('fetch failed'))).toBe('unreachable');
    expect(classifyApiServerError(Object.assign(new Error('request to x failed'), { type: 'system' }))).toBe('unreachable');
    expect(classifyApiServerError(new TypeError('Cannot read properties of undefined'))).toBe('error');
  });

  it('401 and 403 in any of the three shapes are unauthorized', () => {
    expect(classifyApiServerError({ code: 401 })).toBe('unauthorized');
    expect(classifyApiServerError({ statusCode: 403 })).toBe('unauthorized');
    expect(classifyApiServerError({ response: { status: 403 } })).toBe('unauthorized');
  });

  it('certificate failures are tls', () => {
    for (const code of ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID']) {
      expect(classifyApiServerError({ code })).toBe('tls');
    }
  });

  it('real undici shapes: HTTPS to a plain-HTTP port (ERR_SSL_*) is tls, not unreachable', () => {
    const undici = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) });
    for (const code of ['ERR_SSL_PACKET_LENGTH_TOO_LONG', 'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_NOT_YET_VALID', 'UNABLE_TO_GET_ISSUER_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'HOSTNAME_MISMATCH']) {
      expect(classifyApiServerError(undici(code))).toBe('tls');
    }
    expect(classifyApiServerError(undici('ECONNREFUSED'))).toBe('unreachable');
    expect(classifyApiServerError(undici('UND_ERR_SOCKET'))).toBe('unreachable'); // codeless-class transport failure
  });

  it('a DOMException TimeoutError (numeric code 23) and AbortError (20) are not HTTP statuses', () => {
    expect(classifyApiServerError({ name: 'TimeoutError', code: 23 })).toBe('error');
    expect(classifyApiServerError({ name: 'AbortError', code: 20 })).toBe('error');
    expect(describeApiServerError({ name: 'TimeoutError', code: 23 })).toEqual({ name: 'TimeoutError', code: '23' });
    expect(describeApiServerError({ code: 429 })).toEqual({ code: '429', status: 429 });
  });

  it('anything else is error', () => {
    expect(classifyApiServerError({ code: 500 })).toBe('error');
    expect(classifyApiServerError(new Error('boom'))).toBe('error');
    expect(classifyApiServerError(null)).toBe('error');
    expect(classifyApiServerError('x')).toBe('error');
  });
});

describe('describeApiServerError', () => {
  it('keeps only the error name, code and an HTTP status, never the message or arbitrary text', () => {
    const err = Object.assign(new Error('connect to 10.1.2.3 token=SECRET'), { name: 'FetchError', code: 'ERR_X', cause: { code: 'ERR_SSL_PACKET_LENGTH_TOO_LONG' } });
    expect(describeApiServerError(err)).toEqual({ name: 'FetchError', code: 'ERR_SSL_PACKET_LENGTH_TOO_LONG' });
    expect(JSON.stringify(describeApiServerError(err))).not.toContain('SECRET');
    expect(describeApiServerError({ response: { status: 503 }, name: 'HttpError' })).toEqual({ name: 'HttpError', status: 503 });
    expect(describeApiServerError({ name: 'bad name with spaces & text', code: 'has space' })).toEqual({});
    expect(describeApiServerError(null)).toEqual({});
    expect(describeApiServerError('x')).toEqual({});
  });
});

describe('apiServerHint', () => {
  it('unreachable names the override, the kubectl commands and both context values, never a raw error', () => {
    const hint = apiServerHint('unreachable', { allowedCidrs: '10.96.0.1/32', serviceHost: '10.96.0.1' }) ?? '';
    expect(hint).toContain('network.apiServer.cidrs');
    expect(hint).toContain('kubectl get endpointslice kubernetes -n default');
    expect(hint).toContain('kubectl get svc kubernetes -n default');
    expect(hint).toContain('Allowed now: 10.96.0.1/32');
    expect(hint).toContain('resolves the API at 10.96.0.1');
  });

  it('redact: the hint for an unauthenticated route carries neither the allowed CIDRs nor the service host', () => {
    const hint = apiServerHint('unreachable', { allowedCidrs: '10.96.0.1/32,203.0.113.7/32', serviceHost: '10.96.0.1', redact: true }) ?? '';
    expect(hint).not.toContain('203.0.113.7');
    expect(hint).not.toContain('10.96.0.1');
    expect(hint).not.toContain('Allowed now');
    expect(hint).toContain('network.apiServer.cidrs');
    expect(hint).toContain('server log');
    expect(hint).toContain('kubectl get endpointslice kubernetes -n default');
  });

  it('unreachable does not claim a 5s silence (true for an instant ECONNREFUSED too)', () => {
    const hint = apiServerHint('unreachable', {}) ?? '';
    expect(hint).not.toContain('5s');
    expect(hint).toContain('refused or did not answer');
  });

  it('is a fixed text for the other failing states and null otherwise', () => {
    expect(apiServerHint('unauthorized', {})).toContain('401/403');
    expect(apiServerHint('tls', {})).toContain('TLS');
    expect(apiServerHint('error', {})).toContain('unrecognised');
    for (const s of ['ok', 'pending', 'not-in-cluster'] as const) expect(apiServerHint(s, {})).toBeNull();
  });

  it('does not interpolate arbitrary text beyond the two context values', () => {
    const hint = apiServerHint('unreachable', {}) ?? '';
    expect(hint).toContain('Allowed now: (unknown)');
  });
});

describe('runApiServerCheck', () => {
  const now = () => '2026-10-08T00:00:00.000Z';

  it('not in cluster: reports not-in-cluster without calling', async () => {
    let called = 0;
    const r = await runApiServerCheck({ call: async () => { called++; }, timeoutMs: 50, now, inCluster: false });
    expect(r).toEqual({ state: 'not-in-cluster', checkedAt: null, hint: null });
    expect(called).toBe(0);
  });

  it('a resolving call is ok', async () => {
    const r = await runApiServerCheck({ call: async () => ({}), timeoutMs: 50, now, inCluster: true });
    expect(r).toEqual({ state: 'ok', checkedAt: '2026-10-08T00:00:00.000Z', hint: null });
  });

  it('a never-resolving call times out as unreachable with a hint', async () => {
    const r = await runApiServerCheck({
      call: () => new Promise(() => undefined), timeoutMs: 10, now, inCluster: true,
      allowedCidrs: '1.2.3.4/32', serviceHost: '10.0.0.1',
    });
    expect(r.state).toBe('unreachable');
    expect(r.checkedAt).toBe('2026-10-08T00:00:00.000Z');
    expect(r.hint).toContain('Allowed now: 1.2.3.4/32');
  });

  it('a rejecting call is classified', async () => {
    const r = await runApiServerCheck({ call: () => Promise.reject({ code: 403 }), timeoutMs: 50, now, inCluster: true });
    expect(r.state).toBe('unauthorized');
    const e = await runApiServerCheck({ call: () => Promise.reject(new Error('secret-endpoint.internal')), timeoutMs: 50, now, inCluster: true });
    expect(e.state).toBe('error');
    expect(JSON.stringify(e)).not.toContain('secret-endpoint');
  });

  it('onError receives the safe error description once per failing check, not on success', async () => {
    const seen: unknown[] = [];
    const onError = (i: unknown) => seen.push(i);
    await runApiServerCheck({ call: async () => ({}), timeoutMs: 50, now, inCluster: true, onError });
    expect(seen).toEqual([]);
    await runApiServerCheck({ call: () => Promise.reject(Object.assign(new Error('SECRET'), { name: 'HttpError', code: 429 })), timeoutMs: 50, now, inCluster: true, onError });
    expect(seen).toEqual([{ name: 'HttpError', code: '429', status: 429 }]);
    await runApiServerCheck({ call: () => new Promise(() => undefined), timeoutMs: 5, now, inCluster: true, onError });
    expect(seen[1]).toEqual({ name: 'ApiServerTimeoutError' });
  });

  it('a synchronous throw from call is classified, not propagated', async () => {
    const r = await runApiServerCheck({ call: () => { throw { code: 'ECONNREFUSED' }; }, timeoutMs: 50, now, inCluster: true });
    expect(r.state).toBe('unreachable');
  });
});
