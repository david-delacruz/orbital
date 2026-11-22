// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/hitl/src/types.ts
/**
 * packages/hitl/src/types.ts
 *
 * Core types for the SHIELD HITL (human-in-the-loop) approval system.
 */

export interface ApprovalDecisionContext {
  tool: string;
  actor?: string;
  tenantId?: string;
  args?: Record<string, unknown>;
  threatId?: string;
}

export interface ApprovalRequest {
  id: string;                      // caller-supplied unique id (e.g. crypto UUID)
  decision: ApprovalDecisionContext;
  timeoutMs: number;               // ms until auto-reject; caller-supplied
}

export interface ApprovalOutcome {
  outcome: 'approve' | 'reject';
  by?: string;                     // who responded (undefined = timed out)
  at: string;                      // ISO 8601 — caller-supplied for respond(); broker sets for timeout
  timedOut?: true;                 // present and true when timeout fired
}

export interface NotificationSink {
  notify(request: ApprovalRequest & { callbackToken: string }): Promise<void>;
}

export interface ApprovalBroker {
  /**
   * Register a pending approval, send notification, and block until a response
   * arrives or the timeout fires. Always resolves (never rejects).
   * Timeout → { outcome: 'reject', timedOut: true, at: <timeout ISO> }.
   *
   * @param request     The approval request
   * @param timeoutAt   ISO 8601 string for the timeout timestamp (caller-supplied)
   */
  request(
    req: ApprovalRequest,
    timeoutAt: string
  ): Promise<ApprovalOutcome>;

  /**
   * Deliver a human response for a pending approval.
   * @returns true if the response was accepted; false if id unknown, token invalid, or already resolved
   */
  respond(
    id: string,
    callbackToken: string,
    outcome: 'approve' | 'reject',
    by: string,
    at: string
  ): boolean;

  /** True if a request with this id is currently pending */
  isPending(id: string): boolean;
}
