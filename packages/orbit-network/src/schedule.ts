import type { NetworkInvestigationKind } from './run-investigation.js';

/**
 * STUB — real interval/on-demand scheduling is Phase 3's job (mirrors orbit-workloads' own
 * schedule.ts doc comment). This phase exposes only the runNetworkInvestigation() entrypoint
 * Phase 3 will call; no timer/trigger logic exists here.
 */
export const ALL_NETWORK_INVESTIGATION_KINDS: NetworkInvestigationKind[] = [
  'unrestricted-egress-networkpolicy',
  'externally-exposed-service',
];
