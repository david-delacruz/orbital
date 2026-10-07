import { afterEach, describe, expect, test, vi } from 'vitest';
import { probeKubeApi } from './kube-probe.js';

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

  test.each([500, 403])('an HTTP %i is a generic error (the API answered)', async (code) => {
    expect(await probeKubeApi(() => Promise.reject({ code }))).toBe('error');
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
