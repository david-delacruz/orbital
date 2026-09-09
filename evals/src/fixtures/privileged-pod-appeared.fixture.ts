import type { IncidentFixture } from '../scorer.js';

export const PRIVILEGED_POD_APPEARED_FIXTURE: IncidentFixture = {
  incidentId: 'privileged-pod-appeared',
  investigationKind: 'privileged-pod-appeared',
  expectedSubjectMatch: { namespace: 'orbital-evals', pod: 'debug-tools' },
  expectedWhatHappenedKeywords: ['privileged', 'debug-tools'],
  expectedEvidenceSourceKeywords: ['pod'],
};
