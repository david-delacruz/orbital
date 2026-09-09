import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { scoreVerdict, computeRecall, type IncidentFixture } from './scorer.js';

const FIXTURE: IncidentFixture = {
  incidentId: 'crash-loop-new-image',
  investigationKind: 'crash-loop-new-image',
  expectedSubjectMatch: { namespace: 'orbital-evals', pod: 'checkout' },
  expectedWhatHappenedKeywords: ['crashloopbackoff', 'checkout'],
  expectedEvidenceSourceKeywords: ['pod'],
};

function verdict(overrides: Partial<Verdict> = {}): Verdict {
  return {
    id: 'V1', severity: 'HIGH', confidence: 0.9, confidenceRationale: 'r', status: 'Open',
    issuedAt: 't', title: 't', whatHappened: 'checkout-7d9 is in CrashLoopBackOff after a new image.',
    timeline: [], evidence: [{ id: 'E1', source: 'Kubernetes pod status', timestamp: 't', rawFields: {}, rawEventRef: 'r' }],
    checked: [], recommendation: { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' },
    affectedAsset: { namespace: 'orbital-evals', pod: 'checkout-7d9' },
    investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
    ...overrides,
  };
}

describe('scoreVerdict', () => {
  test('matches a verdict that correctly identifies the planted incident', () => {
    const result = scoreVerdict(verdict(), FIXTURE);
    expect(result.matched).toBe(true);
  });

  test('does not match a verdict about an unrelated subject', () => {
    const unrelated = verdict({ whatHappened: 'debug-tools is privileged.', affectedAsset: { namespace: 'orbital-evals', pod: 'debug-tools' } });
    const result = scoreVerdict(unrelated, FIXTURE);
    expect(result.matched).toBe(false);
    expect(result.reasons.length).toBeGreaterThan(0);
  });
});

describe('computeRecall', () => {
  test('computes matched/total', () => {
    const scored = [
      { incidentId: 'a', matched: true, reasons: [] },
      { incidentId: 'b', matched: true, reasons: [] },
      { incidentId: 'c', matched: true, reasons: [] },
      { incidentId: 'd', matched: false, reasons: ['x'] },
    ];
    expect(computeRecall(scored)).toBe(0.75);
  });
});
