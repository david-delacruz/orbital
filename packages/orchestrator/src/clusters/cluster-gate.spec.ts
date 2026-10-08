import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ClusterHealth, RemoteClusterConfig } from '@orbital/core';
import { CredentialError } from '@orbital/core';
import { ClusterGate } from './cluster-gate.js';
import { CLUSTER_FAILURE_MESSAGE } from './cluster-health.js';

const cluster: RemoteClusterConfig = {
  name: 'remote-b', displayName: 'Remote B', server: 'https://172.18.0.3:6443', credentialsDir: '/c/b',
  namespaces: ['orbital-evals'], scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3_600_000,
};

let nowMs: number;
beforeEach(() => {
  vi.useFakeTimers();
  nowMs = Date.UTC(2026, 9, 8, 12, 0, 0);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function make(probe: () => Promise<void>, over: { readExpiry?: () => Date | null; onTransition?: (h: ClusterHealth) => Promise<void> } = {}) {
  const transitions: ClusterHealth[] = [];
  const gate = new ClusterGate({
    cluster,
    probe,
    readExpiry: over.readExpiry ?? (() => null),
    onTransition: over.onTransition ?? (async (h) => { transitions.push(h); }),
    now: () => nowMs,
  });
  return { gate, transitions };
}

describe('ClusterGate', () => {
  test('concurrent ready() calls share one probe (single-flight)', async () => {
    const probe = vi.fn(async () => {});
    const { gate } = make(probe);
    const [a, b] = await Promise.all([gate.ready(), gate.ready()]);
    expect([a, b]).toEqual([true, true]);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  test('a success is cached for 30 s, then probed again', async () => {
    const probe = vi.fn(async () => {});
    const { gate } = make(probe);
    await gate.ready();
    nowMs += 29_999;
    expect(await gate.ready()).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
    nowMs += 2;
    expect(await gate.ready()).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  test('a probe that never settles closes the gate after probeTimeoutMs with state unreachable', async () => {
    const probe = vi.fn(() => new Promise<void>(() => {}));
    const { gate } = make(probe);
    const pending = gate.ready();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toBe(false);
    expect(gate.health()).toMatchObject({ state: 'unreachable', consecutiveFailures: 1, message: CLUSTER_FAILURE_MESSAGE.unreachable });
  });

  test('a probe that rejects after the timeout already won does not become an unhandled rejection', async () => {
    let rejectProbe!: (e: Error) => void;
    const probe = () => new Promise<void>((_, reject) => { rejectProbe = reject; });
    const { gate } = make(probe);
    const pending = gate.ready();
    await vi.advanceTimersByTimeAsync(5000);
    await pending;
    rejectProbe(new Error('late'));
    await vi.advanceTimersByTimeAsync(10);
    expect(gate.health().state).toBe('unreachable');
  });

  test('after a failure the gate stays closed without probing until nextAttemptAt, then backs off further', async () => {
    const probe = vi.fn(async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); });
    const { gate } = make(probe);
    expect(await gate.ready()).toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
    nowMs += 29_999;
    expect(await gate.ready()).toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
    nowMs += 2;
    expect(await gate.ready()).toBe(false);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(Date.parse(gate.health().nextAttemptAt!) - nowMs).toBe(60_000);
  });

  test('onTransition fires once for 5 consecutive failures and again after a recovery and a new failure', async () => {
    let failing = true;
    const probe = vi.fn(async () => { if (failing) throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); });
    const { gate, transitions } = make(probe);
    for (let i = 0; i < 5; i++) {
      await gate.ready();
      nowMs += 3_700_000; // past any backoff
    }
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({ id: 'remote-b', state: 'unreachable', consecutiveFailures: 1 });
    failing = false;
    expect(await gate.ready()).toBe(true);
    nowMs += 31_000;
    failing = true;
    await gate.ready();
    expect(transitions).toHaveLength(2);
  });

  test('a credential problem is classified without echoing its text and closes the gate', async () => {
    const { gate, transitions } = make(async () => { throw new CredentialError('credential-missing'); });
    expect(await gate.ready()).toBe(false);
    expect(gate.health()).toMatchObject({ state: 'credential-missing', message: CLUSTER_FAILURE_MESSAGE['credential-missing'] });
    expect(transitions).toHaveLength(1);
  });

  test('an onTransition failure is logged and never thrown, and never logs the error object', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gate } = make(
      async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); },
      { onTransition: async () => { throw new Error('disk full SECRET-PATH'); } },
    );
    await expect(gate.ready()).resolves.toBe(false);
    const logged = errSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(logged).not.toContain('SECRET-PATH');
  });

  test('logs one line per transition and one on recovery, with fixed text only', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let failing = true;
    const { gate } = make(async () => { if (failing) throw Object.assign(new Error('SECRET-ERR'), { code: 'ECONNREFUSED' }); });
    await gate.ready();
    nowMs += 31_000;
    await gate.ready(); // second consecutive failure: no new line
    nowMs += 70_000;
    failing = false;
    await gate.ready();
    const all = [...logSpy.mock.calls, ...errSpy.mock.calls].map((c) => c.map(String).join(' '));
    expect(all.filter((l) => l.startsWith('[cluster] remote-b unreachable:'))).toEqual([
      `[cluster] remote-b unreachable: ${CLUSTER_FAILURE_MESSAGE.unreachable}`,
    ]);
    expect(all.filter((l) => l === '[cluster] remote-b reachable again')).toHaveLength(1);
    expect(all.join('\n')).not.toContain('SECRET-ERR');
  });

  test('health() reports the token expiry and flags it under 14 days without closing the gate', async () => {
    const expiry = new Date(nowMs + 9 * 86_400_000 + 3_600_000);
    const { gate } = make(async () => {}, { readExpiry: () => expiry });
    await gate.ready();
    expect(gate.health()).toMatchObject({
      state: 'reachable', tokenExpiresAt: expiry.toISOString(), message: 'Token expires in 10 days; rotate it.',
    });
    expect(await gate.ready()).toBe(true);
  });

  test('a token with plenty of time left has no message; an unreadable expiry is null', async () => {
    const far = new Date(nowMs + 60 * 86_400_000);
    const a = make(async () => {}, { readExpiry: () => far });
    await a.gate.ready();
    expect(a.gate.health()).toMatchObject({ tokenExpiresAt: far.toISOString(), message: null });
    const b = make(async () => {});
    await b.gate.ready();
    expect(b.gate.health().tokenExpiresAt).toBeNull();
  });

  test('health() before any probe is pending and carries the cluster identity', () => {
    const { gate } = make(async () => {});
    expect(gate.health()).toMatchObject({ id: 'remote-b', displayName: 'Remote B', kind: 'remote', namespaces: ['orbital-evals'], state: 'pending' });
  });
});
