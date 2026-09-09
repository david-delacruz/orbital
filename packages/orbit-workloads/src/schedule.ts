import type { InvestigationKind } from './run-investigation.js';

/**
 * STUB — real interval/on-demand scheduling is Phase 3's job (plan_v1.md Phase 3:
 * "Scheduler (interval + on-demand trigger), fan-out to orbits"). This phase exposes only
 * the runInvestigation() entrypoint Phase 3 will call; no timer/trigger logic exists here.
 */
export const ALL_INVESTIGATION_KINDS: InvestigationKind[] = [
  'crash-loop-new-image',
  'privileged-pod-appeared',
  'unusual-egress-from-events',
  'service-account-cluster-admin',
];
