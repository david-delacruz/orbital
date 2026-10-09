import { describe, test, expect } from 'vitest';
import { crossOrbitSubject, serviceAccountIsElsewhere, SubjectDeliveryGate } from './subject.js';
import type { Severity, Verdict } from './verdict.js';

type V = Pick<Verdict, 'affectedAsset' | 'cluster' | 'severity'>;
const sa = (over: Partial<V['affectedAsset']> = {}, severity: Severity = 'HIGH', cluster?: string): V => ({
  affectedAsset: { serviceAccount: 'suspicious-sa', namespace: 'orbital-evals', ...over },
  severity,
  ...(cluster ? { cluster } : {}),
});

describe('crossOrbitSubject', () => {
  test('is the same for any orbit looking at the same service account', () => {
    expect(crossOrbitSubject(sa())).toBe(crossOrbitSubject(sa()));
    expect(crossOrbitSubject(sa())).toBeDefined();
  });

  test('differs by namespace, service account and cluster', () => {
    const base = crossOrbitSubject(sa());
    expect(crossOrbitSubject(sa({ namespace: 'other' }))).not.toBe(base);
    expect(crossOrbitSubject(sa({ serviceAccount: 'other-sa' }))).not.toBe(base);
    expect(crossOrbitSubject(sa({}, 'HIGH', 'thaamiru'))).not.toBe(base);
  });

  test('is undefined for pods, owners and namespace-wide findings, which must stay separate', () => {
    expect(crossOrbitSubject({ affectedAsset: { pod: 'p', namespace: 'n' } })).toBeUndefined();
    expect(crossOrbitSubject({ affectedAsset: { owner: 'o', namespace: 'n' } })).toBeUndefined();
    expect(crossOrbitSubject({ affectedAsset: { namespace: 'n' } })).toBeUndefined();
  });
});

describe('serviceAccountIsElsewhere', () => {
  test('skips a run for another namespace than the service account lives in', () => {
    expect(serviceAccountIsElsewhere({ serviceAccount: 'sa', namespace: 'orbital-evals' }, 'default')).toBe(true);
  });

  test('keeps the run for the service account\'s own namespace', () => {
    expect(serviceAccountIsElsewhere({ serviceAccount: 'sa', namespace: 'default' }, 'default')).toBe(false);
  });

  test('never skips when the service account or the namespace is not named', () => {
    expect(serviceAccountIsElsewhere({ namespace: 'other' }, 'default')).toBe(false);
    expect(serviceAccountIsElsewhere({ serviceAccount: 'sa' }, 'default')).toBe(false);
    expect(serviceAccountIsElsewhere({}, 'default')).toBe(false);
  });
});

describe('SubjectDeliveryGate', () => {
  test('delivers the first verdict and holds back an equal one from another orbit', () => {
    const gate = new SubjectDeliveryGate();
    expect(gate.shouldDeliver(sa())).toBe(true);
    expect(gate.shouldDeliver(sa())).toBe(false);
    expect(gate.shouldDeliver(sa({}, 'MEDIUM'))).toBe(false);
  });

  test('delivers again when a later verdict is more severe, then holds back the lesser ones', () => {
    const gate = new SubjectDeliveryGate();
    expect(gate.shouldDeliver(sa({}, 'MEDIUM'))).toBe(true);
    expect(gate.shouldDeliver(sa({}, 'CRITICAL'))).toBe(true);
    expect(gate.shouldDeliver(sa({}, 'HIGH'))).toBe(false);
  });

  test('delivers again after the ttl', () => {
    let t = 0;
    const gate = new SubjectDeliveryGate(1000, () => t);
    expect(gate.shouldDeliver(sa())).toBe(true);
    t = 999;
    expect(gate.shouldDeliver(sa())).toBe(false);
    t = 1000;
    expect(gate.shouldDeliver(sa())).toBe(true);
  });

  test('never holds back a verdict without a shared subject, or a different service account', () => {
    const gate = new SubjectDeliveryGate();
    const pod: V = { affectedAsset: { pod: 'p', namespace: 'n' }, severity: 'HIGH' };
    expect(gate.shouldDeliver(pod)).toBe(true);
    expect(gate.shouldDeliver(pod)).toBe(true);
    expect(gate.shouldDeliver(sa())).toBe(true);
    expect(gate.shouldDeliver(sa({ serviceAccount: 'other' }))).toBe(true);
  });
});
