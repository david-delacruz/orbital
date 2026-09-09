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
});
