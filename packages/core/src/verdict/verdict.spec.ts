import { describe, test, expect } from 'vitest';
import { VerdictSchema, SeveritySchema, VerdictStatusSchema, orbitsInvolved, type Verdict } from './verdict.js';

function minimalValidVerdict(): Verdict {
  return {
    id: 'VRD-0001',
    severity: 'HIGH',
    confidence: 0.5,
    confidenceRationale: 'r',
    status: 'Open',
    issuedAt: '2026-09-09T00:00:00.000Z',
    title: 't',
    whatHappened: 'w',
    timeline: [
      { time: '00:00', orbit: 'Identity', summary: 's1', detail: 'd1', evidenceRef: 'E1' },
      { time: '00:01', orbit: 'Orchestrator', summary: 's2', detail: 'd2' },
    ],
    evidence: [{ id: 'E1', source: 'x', timestamp: 't', rawFields: {}, rawEventRef: 'r' }],
    checked: [{ claim: 'c', reason: 'r', reassuring: true }],
    recommendation: { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' },
    affectedAsset: { pod: 'p', namespace: 'n', node: 'nd', image: 'i', serviceAccount: 'sa', owner: 'o' },
    investigationTrace: {
      durationSeconds: 1,
      costEur: 0.01,
      steps: [{ tier: 'SLM', description: 'd' }, { tier: 'LLM', actor: 'Orchestrator', description: 'd2' }],
    },
    relatedVerdicts: [{ id: 'VRD-0000', title: 't2', orbit: 'Identity', severity: 'MEDIUM', issuedAt: '2026-01-01T00:00:00.000Z', relation: 'same user' }],
  };
}

describe('VerdictSchema', () => {
  test('parses a minimal valid verdict', () => {
    expect(VerdictSchema.parse(minimalValidVerdict())).toEqual(minimalValidVerdict());
  });

  test('rejects confidence above 1', () => {
    expect(() => VerdictSchema.parse({ ...minimalValidVerdict(), confidence: 1.5 })).toThrow();
  });

  test('rejects confidence below 0', () => {
    expect(() => VerdictSchema.parse({ ...minimalValidVerdict(), confidence: -0.1 })).toThrow();
  });

  test('rejects an invalid severity enum member', () => {
    expect(() => VerdictSchema.parse({ ...minimalValidVerdict(), severity: 'EXTREME' })).toThrow();
  });

  test('accepts an empty relatedVerdicts array', () => {
    expect(VerdictSchema.parse({ ...minimalValidVerdict(), relatedVerdicts: [] }).relatedVerdicts).toEqual([]);
  });

  test('affectedAsset fields are all optional (partial asset still valid)', () => {
    const v = { ...minimalValidVerdict(), affectedAsset: { pod: 'p' } };
    expect(VerdictSchema.parse(v).affectedAsset).toEqual({ pod: 'p' });
  });

  test('SeveritySchema has exactly the 4 documented levels', () => {
    expect(SeveritySchema.options).toEqual(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
  });

  test('VerdictStatusSchema includes Inconclusive (for Phase 3 forward-compat)', () => {
    expect(VerdictStatusSchema.options).toContain('Inconclusive');
  });

  test('orbitsInvolved() returns distinct orbits from the timeline', () => {
    expect(orbitsInvolved(minimalValidVerdict())).toEqual(['Identity', 'Orchestrator']);
  });

  test('investigationTrace step accepts and round-trips an optional durationSeconds', () => {
    const v = minimalValidVerdict();
    v.investigationTrace.steps[0] = { ...v.investigationTrace.steps[0], durationSeconds: 0.4 };
    const parsed = VerdictSchema.parse(v);
    expect(parsed.investigationTrace.steps[0]?.durationSeconds).toBe(0.4);
  });

  test('investigationTrace step is still valid with no durationSeconds (optional, backward-compatible)', () => {
    expect(VerdictSchema.parse(minimalValidVerdict()).investigationTrace.steps[0]?.durationSeconds).toBeUndefined();
  });

  test('accepts and round-trips an optional confidenceFactors array on Verdict', () => {
    const v = { ...minimalValidVerdict(), confidenceFactors: [{ delta: -0.08, reason: 'the user has not been asked to confirm the session' }] };
    expect(VerdictSchema.parse(v).confidenceFactors).toEqual([{ delta: -0.08, reason: 'the user has not been asked to confirm the session' }]);
  });

  test('Verdict is still valid with no confidenceFactors (optional, backward-compatible)', () => {
    expect(VerdictSchema.parse(minimalValidVerdict()).confidenceFactors).toBeUndefined();
  });

  test('affectedAsset accepts and round-trips an optional replicas string', () => {
    const base = minimalValidVerdict();
    const v = { ...base, affectedAsset: { ...base.affectedAsset, replicas: '3 · 2 nominal' } };
    expect(VerdictSchema.parse(v).affectedAsset.replicas).toBe('3 · 2 nominal');
  });

  test('Verdict is still valid with no remediationAction (optional, backward-compatible)', () => {
    expect(VerdictSchema.parse(minimalValidVerdict()).remediationAction).toBeUndefined();
  });

  test('accepts and round-trips a valid remediationAction on Verdict', () => {
    const remediationAction = {
      type: 'DeleteResource' as const,
      resourceKind: 'ClusterRoleBinding' as const,
      name: 'default-cluster-admin',
    };
    const v = { ...minimalValidVerdict(), remediationAction };
    expect(VerdictSchema.parse(v).remediationAction).toEqual(remediationAction);
  });

  test('rejects an invalid remediationAction shape', () => {
    const v = { ...minimalValidVerdict(), remediationAction: { type: 'DeleteResource', resourceKind: 'Role', name: 'x' } };
    expect(() => VerdictSchema.parse(v)).toThrow();
  });
});
