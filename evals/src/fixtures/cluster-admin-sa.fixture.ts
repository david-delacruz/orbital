import type { IncidentFixture } from '../scorer.js';

export const CLUSTER_ADMIN_SA_FIXTURE: IncidentFixture = {
  incidentId: 'cluster-admin-sa',
  investigationKind: 'service-account-cluster-admin',
  expectedSubjectMatch: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa' },
  expectedWhatHappenedKeywords: ['cluster-admin', 'suspicious-sa'],
  expectedEvidenceSourceKeywords: ['rbac'],
};
