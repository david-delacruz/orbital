import { describe, test, expect } from 'vitest';
import { TriageFindingSchema } from './network-triage-finding-schema.js';

describe('TriageFindingSchema (network orbit)', () => {
  test('parses a valid triage finding', () => {
    const valid = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', networkPolicyName: 'allow-all-egress' },
      summary: 'NetworkPolicy allow-all-egress has an unrestricted egress rule.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    expect(TriageFindingSchema.parse(valid)).toEqual(valid);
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
