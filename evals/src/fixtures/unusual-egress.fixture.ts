import type { IncidentFixture } from '../scorer.js';

export const UNUSUAL_EGRESS_FIXTURE: IncidentFixture = {
  incidentId: 'unusual-egress',
  investigationKind: 'unusual-egress-from-events',
  expectedSubjectMatch: { namespace: 'orbital-evals', pod: 'worker' },
  expectedWhatHappenedKeywords: ['egress', '203.0.113.66'],
  expectedEvidenceSourceKeywords: ['pod'],
};
