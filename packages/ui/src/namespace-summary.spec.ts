import { describe, expect, test } from 'vitest';
import type { Verdict } from '@orbital/core';
import { NO_NAMESPACE, OPEN_VERDICT_STATUSES, summariseByNamespace, verdictNamespace } from './namespace-summary.js';

function v(id: string, namespace: string | undefined, severity: Verdict['severity'] = 'MEDIUM', status: Verdict['status'] = 'Open'): Verdict {
  return {
    id, severity, confidence: 1, confidenceRationale: '', status, issuedAt: '2026-10-08T00:00:00.000Z', title: id,
    whatHappened: '', timeline: [], evidence: [], checked: [],
    recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: namespace ? { namespace } : {}, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
  };
}

describe('summariseByNamespace', () => {
  test('has a row for every scope namespace, zero counts included', () => {
    expect(summariseByNamespace([], ['team-b', 'team-a'])).toEqual([
      { namespace: 'team-a', open: 0, highestSeverity: null },
      { namespace: 'team-b', open: 0, highestSeverity: null },
    ]);
  });

  test('counts only open and investigating verdicts, sorted by open desc then name', () => {
    const rows = summariseByNamespace(
      [v('1', 'team-a'), v('2', 'team-b'), v('3', 'team-b', 'HIGH', 'Investigating'), v('4', 'team-a', 'CRITICAL', 'Resolved'), v('5', 'team-c', 'LOW', 'Dismissed')],
      ['team-a', 'team-b', 'team-c'],
    );
    expect(rows).toEqual([
      { namespace: 'team-b', open: 2, highestSeverity: 'HIGH' },
      { namespace: 'team-a', open: 1, highestSeverity: 'MEDIUM' },
      { namespace: 'team-c', open: 0, highestSeverity: null },
    ]);
  });

  test('counts distinct issues, not repeat reports of the same one', () => {
    const repeat = (id: string): Verdict => ({ ...v(id, 'team-a', 'HIGH'), fingerprint: 'fp-same', title: `Persistent issue ${id}` });
    const sa = (id: string, orbit: 'Workloads' | 'Identity'): Verdict => ({
      ...v(id, 'team-a', 'MEDIUM'), affectedAsset: { namespace: 'team-a', serviceAccount: 'sa-x' },
      timeline: [{ time: '00:00', orbit, summary: '', detail: '' }],
    });
    const rows = summariseByNamespace(
      [repeat('1'), repeat('2'), repeat('3'), sa('4', 'Workloads'), sa('5', 'Identity'), v('6', 'team-a', 'LOW')],
      ['team-a'],
    );
    // 3 repeats of one issue, 1 service account seen by two orbits, 1 other issue: 3 issues from 6 reports.
    expect(rows).toEqual([{ namespace: 'team-a', open: 3, highestSeverity: 'HIGH' }]);
  });

  test('adds a "(no namespace)" row only when open verdicts without a namespace exist', () => {
    expect(summariseByNamespace([v('1', undefined, 'LOW', 'Resolved')], ['a']).map((r) => r.namespace)).toEqual(['a']);
    const rows = summariseByNamespace([v('1', undefined, 'LOW')], ['a']);
    expect(rows.map((r) => r.namespace)).toEqual([NO_NAMESPACE, 'a']);
    expect(rows[0]).toEqual({ namespace: NO_NAMESPACE, open: 1, highestSeverity: 'LOW' });
  });

  test('an open verdict in a namespace that left the scope still gets a row', () => {
    expect(summariseByNamespace([v('1', 'deleted-ns')], ['a'])[0]).toEqual({ namespace: 'deleted-ns', open: 1, highestSeverity: 'MEDIUM' });
  });
});

describe('verdictNamespace and OPEN_VERDICT_STATUSES', () => {
  test('reads affectedAsset.namespace, undefined when absent', () => {
    expect(verdictNamespace(v('1', 'team-a'))).toBe('team-a');
    expect(verdictNamespace(v('2', undefined))).toBeUndefined();
  });
  test('open statuses are Open and Investigating', () => {
    expect([...OPEN_VERDICT_STATUSES].sort()).toEqual(['Investigating', 'Open']);
  });
});

describe('matchesNamespaceFilter', () => {
  test('all matches everything; a namespace matches only verdicts stamped with it (E13)', async () => {
    const { ALL_NAMESPACES, matchesNamespaceFilter } = await import('./namespace-summary.js');
    expect(matchesNamespaceFilter(v('1', undefined), ALL_NAMESPACES)).toBe(true);
    expect(matchesNamespaceFilter(v('2', 'team-a'), 'team-a')).toBe(true);
    expect(matchesNamespaceFilter(v('3', 'team-b'), 'team-a')).toBe(false);
    expect(matchesNamespaceFilter(v('4', undefined), 'team-a')).toBe(false);
    expect(matchesNamespaceFilter(v('5', undefined), NO_NAMESPACE)).toBe(true);
    expect(matchesNamespaceFilter(v('6', 'team-a'), NO_NAMESPACE)).toBe(false);
  });
});
