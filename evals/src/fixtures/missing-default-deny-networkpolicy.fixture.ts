import type { IncidentFixture } from '../scorer.js';

export const MISSING_DEFAULT_DENY_NETWORKPOLICY_FIXTURE: IncidentFixture = {
  incidentId: 'missing-default-deny-networkpolicy',
  investigationKind: 'missing-default-deny-networkpolicy',
  expectedSubjectMatch: { namespace: 'orbital-evals' },
  expectedWhatHappenedKeywords: ['networkpolicy', 'orbital-evals'],
  expectedEvidenceSourceKeywords: ['networkpolic'],
};
