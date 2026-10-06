import type { Verdict } from '@orbital/core';
import type { InvestigationContext } from './investigations/types.js';
import { investigateExcessivePermissionBinding } from './investigations/excessive-permission-binding.js';
import { investigateCrossNamespaceRoleBinding } from './investigations/cross-namespace-role-binding.js';

export type IdentityInvestigationKind =
  | 'excessive-permission-binding'
  | 'cross-namespace-role-binding';

const DISPATCH: Record<IdentityInvestigationKind, (ctx: InvestigationContext) => Promise<Verdict | null>> = {
  'excessive-permission-binding': investigateExcessivePermissionBinding,
  'cross-namespace-role-binding': investigateCrossNamespaceRoleBinding,
};

/** Phase 3's orchestrator entrypoint into this orbit (mirrors orbit-workloads'/orbit-network's
 *  own run-investigation.ts). Real scheduling/fan-out is Phase 3's job. */
export async function runIdentityInvestigation(kind: IdentityInvestigationKind, ctx: InvestigationContext): Promise<Verdict | null> {
  return DISPATCH[kind]({ ...ctx, investigationKind: kind });
}
