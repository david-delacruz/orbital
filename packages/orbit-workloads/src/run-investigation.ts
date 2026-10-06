import type { Verdict } from '@orbital/core';
import type { InvestigationContext } from './investigations/types.js';
import { investigateCrashLoopNewImage } from './investigations/crash-loop-new-image.js';
import { investigatePrivilegedPodAppeared } from './investigations/privileged-pod-appeared.js';
import { investigateUnusualEgressFromEvents } from './investigations/unusual-egress-from-events.js';
import { investigateServiceAccountClusterAdmin } from './investigations/service-account-cluster-admin.js';

export type InvestigationKind =
  | 'crash-loop-new-image'
  | 'privileged-pod-appeared'
  | 'unusual-egress-from-events'
  | 'service-account-cluster-admin';

const DISPATCH: Record<InvestigationKind, (ctx: InvestigationContext) => Promise<Verdict | null>> = {
  'crash-loop-new-image': investigateCrashLoopNewImage,
  'privileged-pod-appeared': investigatePrivilegedPodAppeared,
  'unusual-egress-from-events': investigateUnusualEgressFromEvents,
  'service-account-cluster-admin': investigateServiceAccountClusterAdmin,
};

/** Phase 3's orchestrator entrypoint into this orbit. Real scheduling/fan-out is Phase 3's
 *  job — see schedule.ts for the explicit stub this replaces. */
export async function runInvestigation(kind: InvestigationKind, ctx: InvestigationContext): Promise<Verdict | null> {
  return DISPATCH[kind]({ ...ctx, investigationKind: kind });
}
