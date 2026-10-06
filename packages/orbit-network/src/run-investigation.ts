import type { Verdict } from '@orbital/core';
import type { InvestigationContext } from './investigations/types.js';
import { investigateUnrestrictedEgressNetworkPolicy } from './investigations/unrestricted-egress-networkpolicy.js';
import { investigateExternallyExposedService } from './investigations/externally-exposed-service.js';

export type NetworkInvestigationKind =
  | 'unrestricted-egress-networkpolicy'
  | 'externally-exposed-service';

const DISPATCH: Record<NetworkInvestigationKind, (ctx: InvestigationContext) => Promise<Verdict | null>> = {
  'unrestricted-egress-networkpolicy': investigateUnrestrictedEgressNetworkPolicy,
  'externally-exposed-service': investigateExternallyExposedService,
};

/** Phase 3's orchestrator entrypoint into this orbit (mirrors orbit-workloads' own
 *  run-investigation.ts). Real scheduling/fan-out is Phase 3's job. */
export async function runNetworkInvestigation(kind: NetworkInvestigationKind, ctx: InvestigationContext): Promise<Verdict | null> {
  return DISPATCH[kind]({ ...ctx, investigationKind: kind });
}
