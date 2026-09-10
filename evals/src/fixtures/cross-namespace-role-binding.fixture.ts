import type { IncidentFixture } from '../scorer.js';

export const CROSS_NAMESPACE_ROLE_BINDING_FIXTURE: IncidentFixture = {
  incidentId: 'cross-namespace-role-binding',
  investigationKind: 'cross-namespace-role-binding',
  // No pod/serviceAccount field — this investigation's tool never returns pods, only the
  // RoleBinding object itself (mirrors unrestricted-egress-networkpolicy.fixture.ts's own
  // no-pod-tool precedent).
  expectedSubjectMatch: { namespace: 'orbital-evals', owner: 'cross-namespace-role-binding' },
  expectedWhatHappenedKeywords: ['cross-namespace', 'cross-ns-sa'],
  expectedEvidenceSourceKeywords: ['rbac'],
};
