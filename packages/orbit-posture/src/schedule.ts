import type { PostureInvestigationKind } from './run-investigation.js';

/**
 * STUB — real interval/on-demand scheduling is Phase 3's job (mirrors orbit-identity's/
 * orbit-workloads'/orbit-network's own schedule.ts doc comment). This phase exposes only the
 * runPostureInvestigation() entrypoint Phase 3 will call; no timer/trigger logic exists here.
 */
export const ALL_POSTURE_INVESTIGATION_KINDS: PostureInvestigationKind[] = [
  'orphaned-powerful-serviceaccount',
  'missing-default-deny-networkpolicy',
];
