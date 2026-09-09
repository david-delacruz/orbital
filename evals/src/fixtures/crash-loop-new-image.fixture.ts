import type { IncidentFixture } from '../scorer.js';

export const CRASH_LOOP_NEW_IMAGE_FIXTURE: IncidentFixture = {
  incidentId: 'crash-loop-new-image',
  investigationKind: 'crash-loop-new-image',
  expectedSubjectMatch: { namespace: 'orbital-evals', pod: 'checkout' }, // substring match — see scorer.ts
  expectedWhatHappenedKeywords: ['crashloopbackoff', 'checkout', 'image'],
  // 'status' matches investigateCrashLoopNewImage's real evidence.source ('Kubernetes pod
  // status') and genuinely fails for a different investigation's evidence.source ('Kubernetes
  // pod logs' / 'Kubernetes RBAC bindings') — unlike the old 'pod' keyword, which matched
  // unconditionally via every investigation's boilerplate `rawEventRef` (`k8s://.../pods/...`)
  // regardless of which investigation actually produced the evidence (see evals/src/scorer.spec.ts).
  expectedEvidenceSourceKeywords: ['status'],
};
