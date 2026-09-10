import type { IncidentFixture } from '../scorer.js';

export const UNRESTRICTED_EGRESS_NETWORKPOLICY_FIXTURE: IncidentFixture = {
  incidentId: 'unrestricted-egress-networkpolicy',
  investigationKind: 'unrestricted-egress-networkpolicy',
  // No pod/owner field — this investigation's tool never returns pods, only the
  // NetworkPolicy object itself (see the planted incident's own doc comment in the plan).
  expectedSubjectMatch: { namespace: 'orbital-evals' },
  expectedWhatHappenedKeywords: ['egress', 'networkpolicy'],
  expectedEvidenceSourceKeywords: ['networkpolicy'],
};
