import { TrustedToolRegistry, createEvaluator } from '@orbital/core';
import type { ApprovalContext, ApprovalDecision, PolicyArtifact, ToolHandler } from '@orbital/core';
import { POSTURE_POLICY } from './posture-policy.js';
import { evaluateToolCall } from './evaluate-tool-call.js';

function policyFor(evaluator: ReturnType<typeof createEvaluator>, scope: 'tool.call'): (ctx: ApprovalContext) => ApprovalDecision {
  return (ctx) => evaluateToolCall(evaluator, ctx, { scope, matchedOn: 'none' });
}

/**
 * The real construction site for orbital/CLAUDE.md's hard rule ("every tool goes through
 * TrustedToolRegistry") for the posture orbit. Every one of the 5 real tool handlers gets the
 * same POSTURE_POLICY-backed ApprovalPolicy; an unlisted tool name is never dispatchable at
 * all (ToolRegistry-level closure), so requestApproval is never actually invoked by this
 * phase's own policy (POSTURE_POLICY.threats is empty, so no threat ever returns
 * 'require_approval') — it is still wired to fail closed (return false) rather than omitted,
 * matching TrustedToolRegistry's own fail-closed contract for any future threat definition
 * that does use 'require_approval'.
 *
 * `policy`: optional runtime override, defaulting to the module's existing hardcoded
 * POSTURE_POLICY, mirroring orbit-identity/orbit-network's own create-trusted-registry.ts
 * bridge.
 */
export function createPostureTrustedRegistry(handlers: ToolHandler[], policy: PolicyArtifact = POSTURE_POLICY): TrustedToolRegistry {
  const evaluator = createEvaluator(policy);
  const policies: Record<string, (ctx: ApprovalContext) => ApprovalDecision> = {};
  for (const h of handlers) policies[h.name] = policyFor(evaluator, 'tool.call');

  return new TrustedToolRegistry(
    handlers,
    { policies, requestApproval: async () => false },
    { kind: 'agent', id: 'posture-orbit' },
  );
}
