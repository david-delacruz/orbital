import { describe, test, expect } from 'vitest';
import { TriageFindingSchema } from './posture-triage-finding-schema.js';

describe('TriageFindingSchema (posture orbit)', () => {
  test('parses a valid triage finding for orphaned-powerful-serviceaccount (serviceAccount/roleName subject)', () => {
    const valid = {
      incidentDetected: true,
      subject: {
        namespace: 'orbital-evals',
        serviceAccount: 'orphaned-sa',
        roleName: 'wildcard-role',
        roleKind: 'Role',
      },
      summary: 'ServiceAccount orphaned-sa is bound to a wildcard-granting role with no referencing pods.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    expect(TriageFindingSchema.parse(valid)).toEqual(valid);
  });

  test('parses a valid triage finding for missing-default-deny-networkpolicy (namespace-only subject)', () => {
    const valid = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals' },
      summary: 'No NetworkPolicy objects exist in orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.85,
    };
    expect(TriageFindingSchema.parse(valid)).toEqual(valid);
  });

  test('rejects subject.roleKind values other than "Role" or "ClusterRole"', () => {
    const invalid = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', roleName: 'x', roleKind: 'Deployment' },
      summary: 's',
      supportingEvidenceIds: [],
      confidence: 0.5,
    };
    expect(() => TriageFindingSchema.parse(invalid)).toThrow();
  });

  test('rejects a finding missing subject.namespace', () => {
    const invalid = { incidentDetected: true, subject: {}, summary: 's', supportingEvidenceIds: [], confidence: 0.5 };
    expect(() => TriageFindingSchema.parse(invalid)).toThrow();
  });

  test('rejects confidence outside [0,1]', () => {
    const invalid = { incidentDetected: true, subject: { namespace: 'n' }, summary: 's', supportingEvidenceIds: [], confidence: 1.5 };
    expect(() => TriageFindingSchema.parse(invalid)).toThrow();
  });
});
