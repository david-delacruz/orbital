import type { IncidentFixture } from '../scorer.js';

export const ORPHANED_POWERFUL_SERVICEACCOUNT_FIXTURE: IncidentFixture = {
  incidentId: 'orphaned-powerful-serviceaccount',
  investigationKind: 'orphaned-powerful-serviceaccount',
  expectedSubjectMatch: { namespace: 'orbital-evals', serviceAccount: 'orphaned-powerful-sa' },
  expectedWhatHappenedKeywords: ['wildcard', 'orphaned-powerful-sa'],
  expectedEvidenceSourceKeywords: ['rbac'],
};
