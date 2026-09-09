import type { ApprovalContext, ApprovalDecision, PolicyEvaluator } from '@orbital/core';

export interface ToolCallDecisionInput {
  scope: 'tool.call' | 'network.egress' | 'secrets.read';
  /** 'tool: <name>' format, matching packages/core's DecisionBlock.matched_on convention, or 'none'. */
  matchedOn: string;
}

/** Bridges packages/core's PolicyEvaluator into TrustedToolRegistry's ApprovalPolicy contract. */
export function evaluateToolCall(
  evaluator: PolicyEvaluator,
  ctx: ApprovalContext,
  input: ToolCallDecisionInput,
): ApprovalDecision {
  const result = evaluator.evaluate({
    action: 'log',
    scope: input.scope,
    threat_id: 'none',
    matched_on: input.matchedOn,
    reason: `workloads-orbit tool call: ${ctx.toolName}`,
    context: { tool: ctx.toolName },
  });

  if (result.action === 'block') return 'denied';
  if (result.action === 'require_approval') return 'user-approval';
  return 'not-applicable';
}
