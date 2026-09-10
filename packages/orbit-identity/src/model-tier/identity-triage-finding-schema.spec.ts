import { describe, test, expect } from 'vitest';
import { TriageFindingSchema } from './identity-triage-finding-schema.js';

describe('TriageFindingSchema (identity orbit)', () => {
  test('parses a valid triage finding for excessive-permission-binding (pod/serviceAccount/roleName subject)', () => {
    const valid = {
      incidentDetected: true,
      subject: {
        namespace: 'orbital-evals',
        pod: 'over-privileged-7d9',
        serviceAccount: 'suspicious-sa',
        roleName: 'cluster-admin',
      },
      summary: 'ServiceAccount suspicious-sa is bound to a wildcard-granting role.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    expect(TriageFindingSchema.parse(valid)).toEqual(valid);
  });

  test('parses a valid triage finding for cross-namespace-role-binding (roleBindingName subject)', () => {
    const valid = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', roleBindingName: 'cross-ns-binding' },
      summary: 'RoleBinding cross-ns-binding references a subject in a different namespace.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.85,
    };
    expect(TriageFindingSchema.parse(valid)).toEqual(valid);
  });

  test('parses a valid triage finding that includes subject.roleKind (disambiguates a Role/ClusterRole name collision)', () => {
    const valid = {
      incidentDetected: true,
      subject: {
        namespace: 'orbital-evals',
        pod: 'over-privileged-7d9',
        serviceAccount: 'suspicious-sa',
        roleName: 'shared-name',
        roleKind: 'ClusterRole',
      },
      summary: 'ServiceAccount suspicious-sa is bound to the ClusterRole named shared-name.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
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
