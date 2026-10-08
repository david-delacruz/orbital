import { afterEach, describe, expect, test, vi } from 'vitest';
import { checkApiServer, probeKubeApi } from './kube-probe.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('probeKubeApi', () => {
  test('a resolved version call is ok', async () => {
    expect(await probeKubeApi(async () => ({ major: '1' }))).toBe('ok');
  });

  test('a 401 is unauthorized', async () => {
    expect(await probeKubeApi(() => Promise.reject({ code: 401 }))).toBe('unauthorized');
  });

  test('an HTTP 500 is a generic error (the API answered)', async () => {
    expect(await probeKubeApi(() => Promise.reject({ code: 500 }))).toBe('error');
  });

  // Stale requirement replaced (ADR 0012 D3): a 403 on /version used to be 'error' only because any numeric code
  // other than 401 fell through. The shared classifier (core runApiServerCheck, which this probe now delegates to)
  // defines 401 and 403 as the same fixed state: the API answered and refused this ServiceAccount.
  test('an HTTP 403 is unauthorized, like 401 (one shared classification)', async () => {
    expect(await probeKubeApi(() => Promise.reject({ code: 403 }))).toBe('unauthorized');
  });

  test('a TLS failure is reported as a generic error, not as unreachable', async () => {
    expect(await probeKubeApi(() => Promise.reject({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }))).toBe('error');
  });

  test('checkApiServer returns the shared status (state, checkedAt, fixed hint) from the same probe', async () => {
    const status = await checkApiServer(() => Promise.reject({ code: 'ETIMEDOUT' }), {
      allowedCidrs: '10.96.0.1/32', serviceHost: '10.96.0.1', now: () => '2026-10-08T00:00:00.000Z',
    });
    expect(status.state).toBe('unreachable');
    expect(status.checkedAt).toBe('2026-10-08T00:00:00.000Z');
    expect(status.hint).toContain('network.apiServer.cidrs');
    expect(status.hint).toContain('10.96.0.1/32');
  });

  test('probeKubeApi always probes (it is not gated on being in a cluster)', async () => {
    const getVersion = vi.fn(async () => ({}));
    expect(await probeKubeApi(getVersion)).toBe('ok');
    expect(getVersion).toHaveBeenCalledTimes(1);
  });

  test('a transport failure (no HTTP code) is unreachable', async () => {
    expect(await probeKubeApi(() => Promise.reject(new TypeError('fetch failed')))).toBe('unreachable');
  });

  test('a call that never settles is unreachable after timeoutMs', async () => {
    vi.useFakeTimers();
    const result = probeKubeApi(() => new Promise(() => undefined), 5_000);
    await vi.advanceTimersByTimeAsync(4_999);
    let settled = false;
    void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe('unreachable');
  });

  test('a rejection that arrives after the timeout leaves no unhandled rejection (E20)', async () => {
    vi.useFakeTimers();
    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectLate: (e: unknown) => void = () => undefined;
      const result = probeKubeApi(() => new Promise((_, reject) => { rejectLate = reject; }), 5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await result).toBe('unreachable');
      rejectLate(new Error('late'));
      await vi.advanceTimersByTimeAsync(10);
      vi.useRealTimers();
      await new Promise((r) => setImmediate(r));
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
