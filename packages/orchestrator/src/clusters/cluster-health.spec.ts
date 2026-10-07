import { describe, expect, test } from 'vitest';
import { CredentialError, type ClusterHealth, CLUSTER_HEALTH_STATES } from '@orbital/core';
import {
  CLUSTER_FAILURE_MESSAGE, classifyProbeError, initialClusterHealth, nextHealth, ProbeTimeoutError,
  BACKOFF_BASE_MS,
} from './cluster-health.js';

const fetchFailed = (code: string, where: 'cause' | 'top' | 'errno' = 'cause') => {
  const err = Object.assign(new TypeError('fetch failed'), where === 'cause' ? { cause: { code } } : where === 'top' ? { code } : { errno: code });
  return err;
};

describe('classifyProbeError', () => {
  test('credential problems keep their own state', () => {
    expect(classifyProbeError(new CredentialError('credential-missing'))).toBe('credential-missing');
    expect(classifyProbeError(new CredentialError('credential-invalid'))).toBe('credential-invalid');
  });

  test('401 is unauthorized and 403 is forbidden', () => {
    expect(classifyProbeError({ code: 401 })).toBe('unauthorized');
    expect(classifyProbeError({ statusCode: 401 })).toBe('unauthorized');
    expect(classifyProbeError({ code: 403 })).toBe('forbidden');
    expect(classifyProbeError({ response: { status: 403 } })).toBe('forbidden');
  });

  test.each([
    'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  ])('TLS failure %s is tls-error wherever the code sits', (code) => {
    expect(classifyProbeError(fetchFailed(code, 'cause'))).toBe('tls-error');
    expect(classifyProbeError(fetchFailed(code, 'top'))).toBe('tls-error');
  });

  test('a missing ca.crt read by client-node (ENOENT) is credential-missing', () => {
    expect(classifyProbeError({ code: 'ENOENT' })).toBe('credential-missing');
    expect(classifyProbeError(fetchFailed('ENOENT', 'cause'))).toBe('credential-missing');
  });

  test.each(['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'])('%s is unreachable', (code) => {
    expect(classifyProbeError(fetchFailed(code, 'cause'))).toBe('unreachable');
    expect(classifyProbeError({ code })).toBe('unreachable');
  });

  test('a probe timeout and any unknown error are unreachable', () => {
    expect(classifyProbeError(new ProbeTimeoutError())).toBe('unreachable');
    expect(classifyProbeError(new Error('something odd'))).toBe('unreachable');
    expect(classifyProbeError('a string')).toBe('unreachable');
    expect(classifyProbeError(undefined)).toBe('unreachable');
  });
});

const cfg = { id: 'remote-b', displayName: 'remote-b', namespaces: ['orbital-evals'], backoffMaxMs: 3_600_000 };
const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

describe('nextHealth', () => {
  test('starts pending with no message', () => {
    expect(initialClusterHealth(cfg)).toEqual({
      id: 'remote-b', displayName: 'remote-b', kind: 'remote', namespaces: ['orbital-evals'], state: 'pending',
      message: null, lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null,
    });
  });

  test('success from pending is reachable, resets failures and has no transition', () => {
    const { health, transition, recovered } = nextHealth(initialClusterHealth(cfg), { ok: true }, NOW, cfg);
    expect(health).toMatchObject({
      state: 'reachable', message: null, consecutiveFailures: 0, lastOkAt: iso(NOW), lastCheckedAt: iso(NOW), nextAttemptAt: null,
    });
    expect(transition).toBe(false);
    expect(recovered).toBe(false);
  });

  test('the first failure takes the classified state, counts 1 and backs off 30 s', () => {
    const { health, transition } = nextHealth(initialClusterHealth(cfg), { ok: false, state: 'tls-error' }, NOW, cfg);
    expect(health).toMatchObject({
      state: 'tls-error', consecutiveFailures: 1, nextAttemptAt: iso(NOW + 30_000), message: CLUSTER_FAILURE_MESSAGE['tls-error'],
      lastOkAt: null,
    });
    expect(transition).toBe(true);
    expect(BACKOFF_BASE_MS).toBe(30_000);
  });

  test('backoff doubles per failure and is capped at backoffMaxMs', () => {
    let h = initialClusterHealth(cfg);
    const delays: number[] = [];
    for (let n = 1; n <= 10; n++) {
      h = nextHealth(h, { ok: false, state: 'unreachable' }, NOW, { ...cfg, backoffMaxMs: 600_000 }).health;
      delays.push(Date.parse(h.nextAttemptAt!) - NOW);
    }
    expect(delays).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000, 600_000, 600_000]);
  });

  test('transition fires on entering a failing state and on a change of failing state, not on repeats', () => {
    let h = nextHealth(initialClusterHealth(cfg), { ok: true }, NOW, cfg).health;
    const steps: boolean[] = [];
    for (const state of ['unreachable', 'unreachable', 'unreachable', 'forbidden', 'forbidden'] as const) {
      const r = nextHealth(h, { ok: false, state }, NOW, cfg);
      steps.push(r.transition);
      h = r.health;
    }
    expect(steps).toEqual([true, false, false, true, false]);
  });

  test('recovery resets everything, flags recovered, and a new failure is a new transition', () => {
    let h = nextHealth(initialClusterHealth(cfg), { ok: false, state: 'unreachable' }, NOW, cfg).health;
    const r = nextHealth(h, { ok: true }, NOW + 90_000, cfg);
    expect(r.recovered).toBe(true);
    expect(r.transition).toBe(false);
    expect(r.health).toMatchObject({ state: 'reachable', consecutiveFailures: 0, nextAttemptAt: null, message: null });
    h = r.health;
    expect(nextHealth(h, { ok: false, state: 'unreachable' }, NOW + 120_000, cfg).transition).toBe(true);
  });

  test('every state the reducer can produce has a fixed sentence, and none carries error text', () => {
    const failing = CLUSTER_HEALTH_STATES.filter((s) => !['local', 'pending', 'unknown', 'reachable'].includes(s));
    expect(Object.keys(CLUSTER_FAILURE_MESSAGE).sort()).toEqual([...failing].sort());
    expect(CLUSTER_FAILURE_MESSAGE.unreachable).toBe('No answer from the API server (network path, firewall, or Tailscale ACL).');
    expect(CLUSTER_FAILURE_MESSAGE['tls-error']).toBe('TLS verification failed: wrong ca.crt, or the server address is not in the certificate (set tlsServerName or add --tls-san).');
    expect(CLUSTER_FAILURE_MESSAGE.unauthorized).toBe('The API server rejected the token (expired or revoked); rotate it.');
    expect(CLUSTER_FAILURE_MESSAGE.forbidden).toBe('The token is valid but cannot read the watched namespace; apply the RoleBinding.');
    expect(CLUSTER_FAILURE_MESSAGE['credential-missing']).toBe('No token or ca.crt is mounted; create the Secret named in existingSecret.');
    expect(CLUSTER_FAILURE_MESSAGE['credential-invalid']).toBe('The mounted token is not a valid token; recreate the Secret.');
  });

  test('does not mutate the previous health', () => {
    const prev: ClusterHealth = initialClusterHealth(cfg);
    const copy = structuredClone(prev);
    nextHealth(prev, { ok: false, state: 'forbidden' }, NOW, cfg);
    expect(prev).toEqual(copy);
  });
});
