import type { Verdict } from '@orbital/core';
import type { InvestigationContext } from './investigations/types.js';
import { investigateOrphanedPowerfulServiceAccount } from './investigations/orphaned-powerful-serviceaccount.js';
import { investigateMissingDefaultDenyNetworkPolicy } from './investigations/missing-default-deny-networkpolicy.js';

export type PostureInvestigationKind =
  | 'orphaned-powerful-serviceaccount'
  | 'missing-default-deny-networkpolicy';

const DISPATCH: Record<PostureInvestigationKind, (ctx: InvestigationContext) => Promise<Verdict | null>> = {
  'orphaned-powerful-serviceaccount': investigateOrphanedPowerfulServiceAccount,
  'missing-default-deny-networkpolicy': investigateMissingDefaultDenyNetworkPolicy,
};

/** Phase 3's orchestrator entrypoint into this orbit (mirrors orbit-identity's/
 *  orbit-workloads'/orbit-network's own run-investigation.ts). Real scheduling/fan-out is
 *  Phase 3's job. */
export async function runPostureInvestigation(kind: PostureInvestigationKind, ctx: InvestigationContext): Promise<Verdict | null> {
  return DISPATCH[kind]({ ...ctx, investigationKind: kind });
}
