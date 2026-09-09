import { ALL_INVESTIGATION_KINDS, type InvestigationKind } from '@orbital/orbit-workloads';

/** Phase 3's typed registration for the (currently only) orbit. See this plan's Durable
 *  Decision 6 / Differences From Agreement for why this is a concrete constant, not a generic
 *  plugin interface — a second orbit does not exist yet. */
export const WORKLOADS_ORBIT = {
  kind: 'workloads' as const,
  investigationKinds: ALL_INVESTIGATION_KINDS satisfies InvestigationKind[],
};
