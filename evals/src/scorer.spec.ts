import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { scoreVerdict, computeRecall, type IncidentFixture } from './scorer.js';
import { CRASH_LOOP_NEW_IMAGE_FIXTURE } from './fixtures/crash-loop-new-image.fixture.js';
import { PRIVILEGED_POD_APPEARED_FIXTURE } from './fixtures/privileged-pod-appeared.fixture.js';
import { UNUSUAL_EGRESS_FIXTURE } from './fixtures/unusual-egress.fixture.js';
import { CLUSTER_ADMIN_SA_FIXTURE } from './fixtures/cluster-admin-sa.fixture.js';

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

describe('expectedEvidenceSourceKeywords genuinely discriminate broken evidence (Fix 3, REM-FIX)', () => {
  // Every real investigation's rawEventRef template is `k8s://${namespace}/pods/${subject}`
  // (packages/orbit-workloads/src/investigations/*.ts) — unconditionally containing "/pods/"
  // regardless of which investigation actually ran. A keyword that matches via rawEventRef
  // alone (e.g. the old 'pod' keyword) can never fail, so it proves nothing about whether the
  // evidence source is actually correct for the incident. This suite proves each fixture's
  // expectedEvidenceSourceKeywords would genuinely fail against a verdict carrying a
  // different investigation's real evidence.source value, with the always-true rawEventRef
  // template still present — i.e. the keyword discriminates on `source`, not on the
  // boilerplate rawEventRef.
  function verdictWithEvidenceSource(source: string, whatHappened: string, affectedAsset: Verdict['affectedAsset']): Verdict {
    return {
      id: 'V1', severity: 'HIGH', confidence: 0.9, confidenceRationale: 'r', status: 'Open',
      issuedAt: 't', title: 't', whatHappened,
      timeline: [],
      evidence: [{ id: 'E1', source, timestamp: 't', rawFields: {}, rawEventRef: 'k8s://orbital-evals/pods/some-pod' }],
      checked: [], recommendation: { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' },
      affectedAsset,
      investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
    };
  }

  const REAL_FIXTURES: Array<{ fixture: IncidentFixture; correctSource: string; wrongSource: string }> = [
    { fixture: CRASH_LOOP_NEW_IMAGE_FIXTURE, correctSource: 'Kubernetes pod status', wrongSource: 'Kubernetes RBAC bindings' },
    { fixture: PRIVILEGED_POD_APPEARED_FIXTURE, correctSource: 'Kubernetes pod status', wrongSource: 'Kubernetes RBAC bindings' },
    { fixture: UNUSUAL_EGRESS_FIXTURE, correctSource: 'Kubernetes pod logs', wrongSource: 'Kubernetes pod status' },
    { fixture: CLUSTER_ADMIN_SA_FIXTURE, correctSource: 'Kubernetes RBAC bindings', wrongSource: 'Kubernetes pod status' },
  ];

  for (const { fixture, correctSource, wrongSource } of REAL_FIXTURES) {
    test(`${fixture.incidentId}: evidence keyword matches the real, correct evidence.source`, () => {
      const whatHappened = fixture.expectedWhatHappenedKeywords.join(' ');
      const verdict = verdictWithEvidenceSource(correctSource, whatHappened, {
        ...(fixture.expectedSubjectMatch as Verdict['affectedAsset']),
      });
      const result = scoreVerdict(verdict, fixture);
      expect(result.reasons.some((r) => r.includes('evidence source'))).toBe(false);
    });

    test(`${fixture.incidentId}: evidence keyword genuinely FAILS against a different investigation's real evidence.source (proves it is not tautological via rawEventRef's always-present "/pods/")`, () => {
      const whatHappened = fixture.expectedWhatHappenedKeywords.join(' ');
      const verdict = verdictWithEvidenceSource(wrongSource, whatHappened, {
        ...(fixture.expectedSubjectMatch as Verdict['affectedAsset']),
      });
      const result = scoreVerdict(verdict, fixture);
      expect(result.matched).toBe(false);
      expect(result.reasons.some((r) => r.includes('evidence source'))).toBe(true);
    });
  }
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
