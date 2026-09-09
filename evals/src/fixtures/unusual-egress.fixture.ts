import type { IncidentFixture } from '../scorer.js';

export const UNUSUAL_EGRESS_FIXTURE: IncidentFixture = {
  incidentId: 'unusual-egress',
  investigationKind: 'unusual-egress-from-events',
  expectedSubjectMatch: { namespace: 'orbital-evals', pod: 'worker' },
  expectedWhatHappenedKeywords: ['egress', '203.0.113.66'],
  // 'logs' matches investigateUnusualEgressFromEvents's real evidence.source ('Kubernetes pod
  // logs') and genuinely fails for 'Kubernetes pod status' / 'Kubernetes RBAC bindings' — see
  // crash-loop-new-image.fixture.ts's comment and evals/src/scorer.spec.ts.
  expectedEvidenceSourceKeywords: ['logs'],
};
