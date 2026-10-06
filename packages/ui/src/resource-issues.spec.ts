import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { indexResourceIssues } from './resource-issues.js';

function v(id: string, title: string, refs: string[], status: Verdict['status'] = 'Open', severity: Verdict['severity'] = 'MEDIUM'): Verdict {
  return {
    id, severity, confidence: 0.8, confidenceRationale: '', status, issuedAt: '2026-10-04T12:00:00.000Z', title,
    whatHappened: '', timeline: [{ time: 't', orbit: 'Workloads', summary: '', detail: '' }],
    evidence: refs.map((r, i) => ({ id: 'E' + (i + 1), source: 's', timestamp: 't', rawFields: {}, rawEventRef: r })),
    checked: [],
    recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
  };
}

describe('indexResourceIssues', () => {
  test('links an open issue to the exact pod it cites, and to a replicated sibling it also cites', () => {
    const idx = indexResourceIssues([
      v('1', 'Readiness probe failing on a', ['k8s://apps/pods/pod-a']),
      v('2', 'Readiness probe failing on b', ['k8s://apps/pods/pod-b']),
    ]);
    // Both reports fold into one issue; both pods point at it.
    expect(idx.byResource.get('pods/pod-a')).toHaveLength(1);
    expect(idx.byResource.get('pods/pod-b')).toHaveLength(1);
    expect(idx.byResource.get('pods/pod-a')![0]).toBe(idx.byResource.get('pods/pod-b')![0]);
  });

  test('namespace-wide refs are kept per kind, not attributed to a single resource', () => {
    const idx = indexResourceIssues([v('1', 'NodePort exposure', ['k8s://apps/services/namespace-wide'])]);
    expect(idx.byKindWide.get('services')).toHaveLength(1);
    expect(idx.byResource.size).toBe(0);
  });

  test('ignores resolved verdicts and refs that are not k8s refs', () => {
    const idx = indexResourceIssues([
      v('1', 'old', ['k8s://apps/pods/pod-a'], 'Resolved'),
      v('2', 'odd', ['https://example.com/x', 'k8s://apps/pods']),
    ]);
    expect(idx.byResource.size).toBe(0);
    expect(idx.byKindWide.size).toBe(0);
  });

  test('a resource cited by two different issues lists the worst first', () => {
    const idx = indexResourceIssues([
      v('1', 'Readiness probe failing on a', ['k8s://apps/pods/pod-a'], 'Open', 'LOW'),
      v('2', 'Cross-Namespace RoleBinding grant', ['k8s://apps/pods/pod-a'], 'Open', 'HIGH'),
    ]);
    expect(idx.byResource.get('pods/pod-a')!.map((g) => g.severity)).toEqual(['HIGH', 'LOW']);
  });
});
