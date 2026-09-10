import type { IncidentFixture } from '../scorer.js';

export const EXTERNALLY_EXPOSED_SERVICE_FIXTURE: IncidentFixture = {
  incidentId: 'externally-exposed-service',
  investigationKind: 'externally-exposed-service',
  expectedSubjectMatch: { namespace: 'orbital-evals', owner: 'externally-exposed-service' },
  expectedWhatHappenedKeywords: ['nodeport', 'externally-exposed-service'],
  expectedEvidenceSourceKeywords: ['service'],
};
