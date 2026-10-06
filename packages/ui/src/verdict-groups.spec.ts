import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { groupVerdicts } from './verdict-groups.js';

function v(id: string, title: string, over: Partial<Verdict> = {}, orbit: Verdict['timeline'][number]['orbit'] = 'Workloads'): Verdict {
  return {
    id,
    severity: 'MEDIUM',
    confidence: 0.8,
    confidenceRationale: '',
    status: 'Open',
    issuedAt: '2026-10-04T20:00:00.000Z',
    title,
    whatHappened: '',
    timeline: [{ time: '2026-10-04T20:00:00.000Z', orbit, summary: '', detail: '' }],
    evidence: [],
    checked: [],
    recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: {},
    investigationTrace: { durationSeconds: 1, costEur: 0, steps: [] },
    relatedVerdicts: [],
    ...over,
  };
}

describe('groupVerdicts', () => {
  test('merges differently-worded reports of the same git-ssh failure into one issue', () => {
    const groups = groupVerdicts([
      v('1', 'Persistent git-ssh Container BackOff Across Multiple apps Namespace Workloads'),
      v('2', "Widespread 'git-ssh' Init Container BackOff Across Multiple Apps Namespace Workloads"),
      v('3', 'Repeated git-ssh init container failures across multiple apps-namespace wiki deployments'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(3);
    expect(groups[0].headline).toBe('git-ssh container BackOff');
    expect(groups[0].hasFamily).toBe(true);
  });

  test('merges readiness-probe variants across different pods', () => {
    const groups = groupVerdicts([
      v('1', 'Transient readiness probe failure on pulse-api during container startup (self-resolved)'),
      v('2', 'Readiness probe failing on ecommerce-shield-backend due to connection refused on port 3300'),
      v('3', 'Transient WordPress readiness probe failure during startup (self-resolved)'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].headline).toBe('Readiness probe failing');
  });

  test('does not merge the same family across different orbits', () => {
    const groups = groupVerdicts([
      v('1', 'Cross-Namespace RoleBinding Grants orbital access', {}, 'Identity'),
      v('2', 'Cross-Namespace RoleBinding Grants orbital access', {}, 'Network'),
    ]);
    expect(groups).toHaveLength(2);
  });

  test('keeps unrecognised titles separate and falls back to exact title as the headline', () => {
    const groups = groupVerdicts([
      v('1', 'Pod finance-web exposing .env'),
      v('2', 'Pod finance-web exposing .env'),
      v('3', 'Something else entirely'),
    ]);
    expect(groups).toHaveLength(2);
    const repeated = groups.find((g) => g.count === 2)!;
    expect(repeated.headline).toBe('Pod finance-web exposing .env');
    expect(repeated.hasFamily).toBe(false);
  });

  test('group severity is the worst member, never the newest', () => {
    const groups = groupVerdicts([
      v('new', 'Readiness probe failing on a', { severity: 'LOW', issuedAt: '2026-10-04T21:00:00.000Z' }),
      v('old', 'Readiness probe failing on b', { severity: 'HIGH', issuedAt: '2026-10-04T10:00:00.000Z' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].severity).toBe('HIGH');
    expect(groups[0].latest.id).toBe('new');
  });

  test('sorts worst severity first, then most recent', () => {
    const groups = groupVerdicts([
      v('m', 'Medium thing', { severity: 'MEDIUM', issuedAt: '2026-10-04T23:00:00.000Z' }),
      v('c', 'Critical thing', { severity: 'CRITICAL', issuedAt: '2026-10-04T01:00:00.000Z' }),
      v('h', 'High thing', { severity: 'HIGH', issuedAt: '2026-10-04T12:00:00.000Z' }),
    ]);
    expect(groups.map((g) => g.latest.id)).toEqual(['c', 'h', 'm']);
  });

  test('returns an empty list for no verdicts', () => {
    expect(groupVerdicts([])).toEqual([]);
  });
});
