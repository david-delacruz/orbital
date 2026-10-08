import { describe, test, expect } from 'vitest';
import type { AuditEntry, AuditEntryInput, AuditStore } from '../audit-log/types.js';
import { appendTickSummary, type TickSummary } from '../status/tick-summary.js';
import { appendVerdict } from './verdict-log.js';
import { scopeFingerprint, stampCluster, clusterScopedStore } from './cluster-stamp.js';
import { vrd0142Fixture } from './__fixtures__/vrd-0142.js';
import type { Verdict } from './verdict.js';

const withAction: Verdict = {
  ...vrd0142Fixture,
  fingerprint: 'fp-abc123abc123',
  remediationAction: { type: 'DeleteResource', resourceKind: 'RoleBinding', name: 'grant-admin', namespace: 'prod' },
};

function fakeStore() {
  const appended: AuditEntryInput[] = [];
  const calls: string[] = [];
  const store: AuditStore = {
    async append(entry) { appended.push(entry); return { ...entry, seq: appended.length, hash: 'h', prevHash: 'p' } as AuditEntry; },
    read() { calls.push('read'); return (async function* () { /* empty */ })(); },
    async verifyChain() { calls.push('verifyChain'); return { valid: true }; },
    async rotateIfExpired() { calls.push('rotateIfExpired'); return { rotated: false }; },
  };
  return { store, appended, calls };
}

const tick: TickSummary = {
  orbit: 'workloads', startedAt: '2026-10-08T10:00:00.000Z', finishedAt: '2026-10-08T10:00:20.000Z',
  namespace: 'apps', kinds: 4, attempted: 4, completed: 4, findings: 0, failed: [],
  kubeApi: 'ok', dailyCapReached: false, resourcesRead: { pods: 1 },
};

describe('stampCluster on an already-stamped verdict (Fable review MUST 1)', () => {
  test('still drops remediationAction (a remote verdict never carries one)', () => {
    const out = stampCluster({ ...withAction, cluster: 'remote-b' }, 'remote-b');
    expect(out.remediationAction).toBeUndefined();
    expect(out.cluster).toBe('remote-b');
  });
  test('an already-stamped verdict without an action is returned as is (same reference)', () => {
    const v: Verdict = { ...vrd0142Fixture, cluster: 'remote-b' };
    expect(stampCluster(v, 'remote-b')).toBe(v);
  });
  test('the scoped store scopes the fingerprint of a verdict that arrives already carrying the cluster and drops its action', async () => {
    const { store, appended } = fakeStore();
    await appendVerdict(clusterScopedStore(store, 'remote-b'), { ...withAction, cluster: 'remote-b' });
    const stored = appended[0]!.args.verdict as Verdict;
    expect(stored.remediationAction).toBeUndefined();
    expect(stored.fingerprint).toBe(scopeFingerprint('fp-abc123abc123', 'remote-b'));
  });
});

describe('stampCluster', () => {
  test('local is the identity (same reference)', () => {
    expect(stampCluster(withAction, 'local')).toBe(withAction);
  });

  test('remote sets cluster, removes remediationAction and scopes the fingerprint', () => {
    const out = stampCluster(withAction, 'thaamiru');
    expect(out.cluster).toBe('thaamiru');
    expect('remediationAction' in out).toBe(false);
    expect(out.fingerprint).toBe(scopeFingerprint('fp-abc123abc123', 'thaamiru'));
    expect(out.fingerprint).not.toBe('fp-abc123abc123');
    expect(out.id).toBe(withAction.id);
  });

  test('an absent fingerprint stays absent', () => {
    const { fingerprint: _f, ...noFp } = withAction;
    expect('fingerprint' in stampCluster(noFp, 'thaamiru')).toBe(false);
  });

  test('is idempotent for the same cluster and refuses a different one', () => {
    const once = stampCluster(withAction, 'b');
    expect(stampCluster(once, 'b')).toEqual(once);
    expect(() => stampCluster(once, 'c')).toThrow(/already stamped/);
  });

  test('never mutates its input', () => {
    const copy = structuredClone(withAction);
    stampCluster(withAction, 'b');
    expect(withAction).toEqual(copy);
  });
});

describe('scopeFingerprint', () => {
  test('local fingerprints are unchanged; remote ones are fp-<12 hex> and cluster-specific', () => {
    expect(scopeFingerprint('fp-abc', 'local')).toBe('fp-abc');
    expect(scopeFingerprint('fp-abc', 'b')).toMatch(/^fp-[0-9a-f]{12}$/);
    expect(scopeFingerprint('fp-abc', 'b')).not.toBe(scopeFingerprint('fp-abc', 'c'));
    expect(scopeFingerprint('fp-abc', 'b')).toBe(scopeFingerprint('fp-abc', 'b'));
  });
});

describe('clusterScopedStore', () => {
  test('local returns the very same store', () => {
    const { store } = fakeStore();
    expect(clusterScopedStore(store, 'local')).toBe(store);
  });

  test('a verdict appended through a remote wrapper is stamped before it reaches the store', async () => {
    const { store, appended } = fakeStore();
    await appendVerdict(clusterScopedStore(store, 'b'), withAction);
    const stored = (appended[0]!.args as { verdict: Verdict }).verdict;
    expect(stored.cluster).toBe('b');
    expect('remediationAction' in stored).toBe(false);
  });

  test('a tick appended through a remote wrapper is stamped; a local tick is untouched', async () => {
    const remote = fakeStore();
    await appendTickSummary(clusterScopedStore(remote.store, 'b'), tick);
    expect((remote.appended[0]!.args as { cluster?: string }).cluster).toBe('b');
    const local = fakeStore();
    await appendTickSummary(clusterScopedStore(local.store, 'local'), tick);
    expect('cluster' in local.appended[0]!.args).toBe(false);
  });

  test('other entries (remediation events) pass through unchanged', async () => {
    const { store, appended } = fakeStore();
    const entry: AuditEntryInput = { timestamp: 't', actor: 'a', tool: 'remediation.requested', args: { x: 1 }, decision: 'log' };
    await clusterScopedStore(store, 'b').append(entry);
    expect(appended[0]).toEqual(entry);
  });

  test('read, verifyChain and rotateIfExpired delegate', async () => {
    const { store, calls } = fakeStore();
    const wrapped = clusterScopedStore(store, 'b');
    wrapped.read();
    await wrapped.verifyChain();
    await wrapped.rotateIfExpired!(1);
    expect(calls).toEqual(['read', 'verifyChain', 'rotateIfExpired']);
  });
});
