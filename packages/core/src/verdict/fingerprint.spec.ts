import { describe, test, expect } from 'vitest';
import { computeFingerprint, subjectKeyOf } from './fingerprint.js';

describe('subjectKeyOf', () => {
  test('strips the ReplicaSet and pod hashes so replacements of one workload share a key', () => {
    expect(subjectKeyOf({ pod: 'finance-web-5b88874bd-5gv5x' })).toBe('finance-web');
    expect(subjectKeyOf({ pod: 'finance-web-7c9d6f5b4-abcde' })).toBe('finance-web');
  });

  test('keeps a plain name that is not hash-suffixed', () => {
    expect(subjectKeyOf({ pod: 'aicraft-wiki-postgres-0' })).toBe('aicraft-wiki-postgres-0');
    expect(subjectKeyOf({ owner: 'orbit-workloads' })).toBe('orbit-workloads');
  });

  test('prefers the pod, then the service account, then the owner; otherwise namespace-wide', () => {
    expect(subjectKeyOf({ pod: 'a-5b88874bd-5gv5x', serviceAccount: 'sa', owner: 'o' })).toBe('a');
    expect(subjectKeyOf({ serviceAccount: 'sa', owner: 'o' })).toBe('sa');
    expect(subjectKeyOf({ owner: 'o' })).toBe('o');
    expect(subjectKeyOf({})).toBe('namespace-wide');
  });
});

describe('computeFingerprint', () => {
  const base = {
    orbit: 'Workloads',
    kind: 'crash-loop-new-image',
    namespace: 'apps',
    asset: { pod: 'finance-web-5b88874bd-5gv5x' },
  };

  test('is stable for the same issue however the model words it or whichever pod replica it saw', () => {
    const a = computeFingerprint(base);
    const b = computeFingerprint({ ...base, asset: { pod: 'finance-web-aaaaaaaaa-zzzzz' } });
    expect(a).toBe(b);
    expect(a).toMatch(/^fp-[0-9a-f]{12}$/);
  });

  test('differs by orbit, kind, namespace and subject', () => {
    const f = computeFingerprint(base);
    expect(computeFingerprint({ ...base, orbit: 'Network' })).not.toBe(f);
    expect(computeFingerprint({ ...base, kind: 'privileged-pod-appeared' })).not.toBe(f);
    expect(computeFingerprint({ ...base, namespace: 'other' })).not.toBe(f);
    expect(computeFingerprint({ ...base, asset: { pod: 'pulse-api-5b88874bd-5gv5x' } })).not.toBe(f);
  });

  test('a missing kind or namespace still yields a stable fingerprint', () => {
    const f = computeFingerprint({ orbit: 'Network', asset: {} });
    expect(f).toBe(computeFingerprint({ orbit: 'Network', asset: {} }));
  });
});
