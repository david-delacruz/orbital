import { describe, test, expect } from 'vitest';
import { createEvaluator } from '@orbital/core';
import type { ApprovalContext } from '@orbital/core';
import { evaluateToolCall } from './evaluate-tool-call.js';
import { WORKLOADS_POLICY } from './workloads-policy.js';

const evaluator = createEvaluator(WORKLOADS_POLICY);
const baseCtx: ApprovalContext = {
  principal: { kind: 'agent', id: 'workloads-orbit' },
  toolName: 'read_pod_logs',
  input: { name: 'p', namespace: 'ns', tailLines: 999999 },
};

describe('evaluateToolCall', () => {
  test("maps a matched 'log' threat action to 'not-applicable' (allowed, logged)", () => {
    const decision = evaluateToolCall(evaluator, baseCtx, {
      scope: 'tool.call',
      matchedOn: 'tool: read_pod_logs',
    });
    expect(decision).toBe('not-applicable');
  });

  test("maps a 'block' PolicyDecision to 'denied'", () => {
    const blockingEvaluator = createEvaluator({
      threats: [{ id: 'X', category: 'test', severity: 'high', action: 'block', description: 'x', match: { tool: 'list_pods' } }],
    });
    const decision = evaluateToolCall(
      blockingEvaluator,
      { ...baseCtx, toolName: 'list_pods' },
      { scope: 'tool.call', matchedOn: 'tool: list_pods' },
    );
    expect(decision).toBe('denied');
  });

  test('maps a no-match (allow) PolicyDecision to not-applicable', () => {
    const decision = evaluateToolCall(evaluator, { ...baseCtx, toolName: 'list_pods' }, {
      scope: 'tool.call',
      matchedOn: 'none',
    });
    expect(decision).toBe('not-applicable');
  });
});
