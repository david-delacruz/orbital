import { describe, test, expect } from 'vitest';
import { TriageFindingSchema } from './triage-finding-schema.js';

describe('TriageFindingSchema', () => {
  test('parses a valid triage finding', () => {
    const valid = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'checkout-7d9', image: 'checkout:1.3.0' },
      summary: 'Pod checkout-7d9 is in CrashLoopBackOff after a new image was pulled.',
      supportingEvidenceIds: ['E1', 'E2'],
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
