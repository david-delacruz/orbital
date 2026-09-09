import { TrustedToolRegistry, createEvaluator } from '@orbital/core';
import type { ApprovalContext, ApprovalDecision, ToolHandler } from '@orbital/core';
import { WORKLOADS_POLICY } from './workloads-policy.js';
import { evaluateToolCall } from './evaluate-tool-call.js';

const evaluator = createEvaluator(WORKLOADS_POLICY);

/** WL-001's only real trigger in this phase: an oversized read_pod_logs.tailLines request
 *  (already clamped server-side by the tool itself — this policy entry exists to make the
 *  attempt visible in the evidence trail, per this plan's Plan-vs-Code Gaps row 2). */
function matchedOnFor(ctx: ApprovalContext): string {
  if (ctx.toolName === 'read_pod_logs') {
    const tailLines = (ctx.input as { tailLines?: number })?.tailLines;
    if (typeof tailLines === 'number' && tailLines > 500) return 'tool: read_pod_logs';
  }
  return 'none';
}

function policyFor(scope: 'tool.call'): (ctx: ApprovalContext) => ApprovalDecision {
  return (ctx) => evaluateToolCall(evaluator, ctx, { scope, matchedOn: matchedOnFor(ctx) });
}

/**
 * The real construction site for orbital/CLAUDE.md's hard rule ("every tool goes through
 * TrustedToolRegistry"). Every one of the 6 real tool handlers gets the same WORKLOADS_POLICY-
 * backed ApprovalPolicy; an unlisted tool name is never dispatchable at all (ToolRegistry-level
 * closure — see Plan-vs-Code Gaps row 2), so requestApproval is never actually invoked by this
 * phase's own policy (no threat in WORKLOADS_POLICY ever returns 'require_approval') — it is
 * still wired to fail closed (return false) rather than omitted, matching TrustedToolRegistry's
 * own fail-closed contract for any future threat definition that does use 'require_approval'.
 */
export function createWorkloadsTrustedRegistry(handlers: ToolHandler[]): TrustedToolRegistry {
  const policies: Record<string, (ctx: ApprovalContext) => ApprovalDecision> = {};
  for (const h of handlers) policies[h.name] = policyFor('tool.call');

  return new TrustedToolRegistry(
    handlers,
    { policies, requestApproval: async () => false },
    { kind: 'agent', id: 'workloads-orbit' },
  );
}
