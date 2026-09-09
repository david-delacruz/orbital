import type { IncidentFixture } from '../scorer.js';

export const PRIVILEGED_POD_APPEARED_FIXTURE: IncidentFixture = {
  incidentId: 'privileged-pod-appeared',
  investigationKind: 'privileged-pod-appeared',
  expectedSubjectMatch: { namespace: 'orbital-evals', pod: 'debug-tools' },
  expectedWhatHappenedKeywords: ['privileged', 'debug-tools'],
  // 'status' matches investigatePrivilegedPodAppeared's real evidence.source ('Kubernetes pod
  // status'), not the boilerplate 'k8s://.../pods/...' rawEventRef every investigation shares —
  // see crash-loop-new-image.fixture.ts's comment and evals/src/scorer.spec.ts.
  expectedEvidenceSourceKeywords: ['status'],
};
