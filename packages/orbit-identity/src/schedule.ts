import type { IdentityInvestigationKind } from './run-investigation.js';

/**
 * STUB — real interval/on-demand scheduling is Phase 3's job (mirrors orbit-workloads'/
 * orbit-network's own schedule.ts doc comment). This phase exposes only the
 * runIdentityInvestigation() entrypoint Phase 3 will call; no timer/trigger logic exists here.
 */
export const ALL_IDENTITY_INVESTIGATION_KINDS: IdentityInvestigationKind[] = [
  'excessive-permission-binding',
  'cross-namespace-role-binding',
];
