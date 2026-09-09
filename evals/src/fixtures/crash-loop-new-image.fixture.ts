import type { IncidentFixture } from '../scorer.js';

export const CRASH_LOOP_NEW_IMAGE_FIXTURE: IncidentFixture = {
  incidentId: 'crash-loop-new-image',
  investigationKind: 'crash-loop-new-image',
  expectedSubjectMatch: { namespace: 'orbital-evals', pod: 'checkout' }, // substring match — see scorer.ts
  expectedWhatHappenedKeywords: ['crashloopbackoff', 'checkout', 'image'],
  expectedEvidenceSourceKeywords: ['pod'],
};
