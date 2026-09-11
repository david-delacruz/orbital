import { ALL_INVESTIGATION_KINDS, type InvestigationKind } from '@orbital/orbit-workloads';
import { ALL_NETWORK_INVESTIGATION_KINDS, type NetworkInvestigationKind } from '@orbital/orbit-network';
import { ALL_IDENTITY_INVESTIGATION_KINDS, type IdentityInvestigationKind } from '@orbital/orbit-identity';
import { ALL_POSTURE_INVESTIGATION_KINDS, type PostureInvestigationKind } from '@orbital/orbit-posture';

/** Phase 3's typed registration for the (currently only) orbit. See this plan's Durable
 *  Decision 6 / Differences From Agreement for why this is a concrete constant, not a generic
 *  plugin interface — a second orbit does not exist yet. */
export const WORKLOADS_ORBIT = {
  kind: 'workloads' as const,
  investigationKinds: ALL_INVESTIGATION_KINDS satisfies InvestigationKind[],
};

/** Phase 3's typed registration for the network orbit (Orbital's second orbit, v1.1 scope). */
export const NETWORK_ORBIT = {
  kind: 'network' as const,
  investigationKinds: ALL_NETWORK_INVESTIGATION_KINDS satisfies NetworkInvestigationKind[],
};

/** Phase 3's typed registration for the identity orbit (Orbital's third orbit, v1.1 scope). */
export const IDENTITY_ORBIT = {
  kind: 'identity' as const,
  investigationKinds: ALL_IDENTITY_INVESTIGATION_KINDS satisfies IdentityInvestigationKind[],
};

/** Phase 3's typed registration for the posture orbit (Orbital's fourth and final v1.1 orbit). */
export const POSTURE_ORBIT = {
  kind: 'posture' as const,
  investigationKinds: ALL_POSTURE_INVESTIGATION_KINDS satisfies PostureInvestigationKind[],
};
