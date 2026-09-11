import * as crypto from 'node:crypto';
import type { ApprovalBroker, AuditAppender, Verdict } from '@orbital/core';
import { appendApprovalEvent, type ApprovalLifecycleEvent } from '@orbital/core';
import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import { executeDeleteResource } from './execute-delete-resource.js';
import type { ResolutionChannelTracker, ConfirmationCodeStore } from './custody-store.js';

const APPROVAL_TIMEOUT_MS = 15 * 60_000; // 15 minutes

export interface HandleApplyRequestDeps {
  broker: ApprovalBroker;
  auditAppender: AuditAppender;
  rbac: RbacAuthorizationV1Api;
  now: () => string;
  resolutionChannels: ResolutionChannelTracker;
  confirmationCodes: ConfirmationCodeStore;
  /** Narrow structural subset satisfied by CustodyCapturingNotificationSink -- only the
   *  cleanup method is needed here, since the resolution continuation never needs the raw
   *  custody token itself, only to ensure the entry doesn't leak. */
  custodySink: { discard(approvalId: string): void };
}

/** Wraps appendApprovalEvent() in try/catch + console.error, per the audit-client's own
 *  non-fatal convention -- an audit-append failure must never crash the approval flow itself. */
async function safeAppend(auditAppender: AuditAppender, event: ApprovalLifecycleEvent): Promise<void> {
  try {
    await appendApprovalEvent(auditAppender, event);
  } catch (err) {
    console.error(`[remediation] failed to append ${event.type} audit event for ${event.approvalId}:`, err);
  }
}

/**
 * The core state machine: requests human approval for a verdict's remediationAction, then --
 * once the broker resolves (approve/reject/timeout) -- executes the delete on approval,
 * appending every lifecycle step to the hash-chained evidence log. Returns immediately with the
 * new approvalId and a short-lived confirmationCode (returned ONLY in this function's own
 * return value, i.e. only in the original /apply response) while the approval resolution
 * continues asynchronously in the background.
 */
export async function handleApplyRequest(
  verdict: Verdict,
  deps: HandleApplyRequestDeps,
): Promise<{ approvalId: string; confirmationCode: string }> {
  if (!verdict.remediationAction) throw new Error('verdict has no remediationAction');
  const remediationAction = verdict.remediationAction;
  const approvalId = crypto.randomUUID();
  // Issued at the same instant as approvalId, returned ONLY in this function's own return value.
  const confirmationCode = deps.confirmationCodes.issue(approvalId);
  const requestedAt = deps.now();

  await safeAppend(deps.auditAppender, {
    type: 'requested', approvalId, verdictId: verdict.id, action: remediationAction, timestamp: requestedAt,
  });

  deps.broker.request(
    { id: approvalId, decision: { tool: 'remediation.delete_resource', args: { ...remediationAction } }, timeoutMs: APPROVAL_TIMEOUT_MS },
    new Date(Date.parse(requestedAt) + APPROVAL_TIMEOUT_MS).toISOString(),
  ).then(async (outcome) => {
    const resolvedAt = outcome.at;
    // Read back which surface resolved it (undefined for a real timeout -- no HTTP route ever
    // called record() in that case).
    const channel = outcome.timedOut ? undefined : deps.resolutionChannels.take(approvalId);
    // Regardless of which surface resolved this approval (timeout, external/Slack, or UI --
    // the UI's own /resolve route already consumes both via the HTTP layer, so this is a safe
    // no-op in that case), clean up both stores now so they don't leak unboundedly in this
    // long-lived process.
    deps.confirmationCodes.discard(approvalId);
    deps.custodySink.discard(approvalId);
    await safeAppend(deps.auditAppender, {
      type: outcome.timedOut ? 'timed_out' : outcome.outcome === 'approve' ? 'approved' : 'rejected',
      approvalId, verdictId: verdict.id, action: remediationAction, timestamp: resolvedAt, by: outcome.by, channel,
    });
    if (outcome.outcome !== 'approve') return;
    await safeAppend(deps.auditAppender, {
      type: 'executed', approvalId, verdictId: verdict.id, action: remediationAction, timestamp: deps.now(),
    });
    const result = await executeDeleteResource(deps.rbac, remediationAction);
    await safeAppend(deps.auditAppender, {
      type: 'outcome', approvalId, verdictId: verdict.id, action: remediationAction, timestamp: deps.now(),
      outcome: result.ok ? 'success' : 'failure', errorMessage: result.error,
    });
  }).catch((err) => console.error(`[remediation] approval flow for ${approvalId} failed:`, err));

  return { approvalId, confirmationCode };
}
