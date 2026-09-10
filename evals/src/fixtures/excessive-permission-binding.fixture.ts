import type { IncidentFixture } from '../scorer.js';

export const EXCESSIVE_PERMISSION_BINDING_FIXTURE: IncidentFixture = {
  incidentId: 'excessive-permission-binding',
  investigationKind: 'excessive-permission-binding',
  expectedSubjectMatch: { namespace: 'orbital-evals', serviceAccount: 'overbroad-role-sa' },
  expectedWhatHappenedKeywords: ['wildcard', 'overbroad-role-sa'],
  expectedEvidenceSourceKeywords: ['rbac'],
};
