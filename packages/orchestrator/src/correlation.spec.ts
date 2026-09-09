import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { dedupBySubject, type RunEntry } from './correlation.js';

function fakeVerdict(overrides: Partial<Verdict['affectedAsset']>): Verdict {
  return {
    id: 'VRD-x', severity: 'LOW', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: '', whatHappened: '', timeline: [], evidence: [],
    checked: [],
    recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: overrides, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

describe('dedupBySubject', () => {
  test('drops a second entry with the same investigationKind + affectedAsset subject', () => {
    const entries: RunEntry[] = [
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1' }) },
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1' }) },
    ];
    expect(dedupBySubject(entries)).toHaveLength(1);
  });

  test('keeps entries with 4 distinct subjects', () => {
    const entries: RunEntry[] = [
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1' }) },
      { investigationKind: 'privileged-pod-appeared', verdict: fakeVerdict({ namespace: 'ns', pod: 'p2' }) },
      { investigationKind: 'unusual-egress-from-events', verdict: fakeVerdict({ namespace: 'ns', pod: 'p3' }) },
      { investigationKind: 'service-account-cluster-admin', verdict: fakeVerdict({ namespace: 'ns', serviceAccount: 'sa1' }) },
    ];
    expect(dedupBySubject(entries)).toHaveLength(4);
  });

  test('keeps entries with same investigationKind but distinct pod, and distinct image on the same pod', () => {
    const entries: RunEntry[] = [
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1', image: 'app:v1' }) },
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p2', image: 'app:v1' }) },
      { investigationKind: 'crash-loop-new-image', verdict: fakeVerdict({ namespace: 'ns', pod: 'p1', image: 'app:v2' }) },
    ];
    const result = dedupBySubject(entries);
    expect(result).toHaveLength(3);
    expect(result).toEqual(entries);
  });
});
