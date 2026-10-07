import { describe, expect, it } from 'vitest';
import {
  ApiServerTimeoutError,
  apiServerHint,
  classifyApiServerError,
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

  it('anything else is error', () => {
    expect(classifyApiServerError({ code: 500 })).toBe('error');
    expect(classifyApiServerError(new Error('boom'))).toBe('error');
    expect(classifyApiServerError(null)).toBe('error');
    expect(classifyApiServerError('x')).toBe('error');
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

  it('a synchronous throw from call is classified, not propagated', async () => {
    const r = await runApiServerCheck({ call: () => { throw { code: 'ECONNREFUSED' }; }, timeoutMs: 50, now, inCluster: true });
    expect(r.state).toBe('unreachable');
  });
});
