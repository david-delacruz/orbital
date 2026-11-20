// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/evaluator/src/index.spec.ts
import { describe, it, expect } from 'vitest';
import { createEvaluator, PolicyArtifact } from './evaluator';
import type { DecisionBlock } from './decision-block.js';

describe('evaluator', () => {
  const mockPolicy: PolicyArtifact = {
    threats: [
      {
        id: 'T-001',
        category: 'test',
        severity: 'critical',
        action: 'block',
        description: 'Test threat fixture for evaluator unit tests',
        match: {
          tool: 'dangerous_tool',
        },
      },
    ],
  };

  describe('PolicyEvaluator', () => {
    it('should create an evaluator from a policy', () => {
      const evaluator = createEvaluator(mockPolicy);
      expect(evaluator).toBeDefined();
    });

    it('should evaluate a decision block', () => {
      const evaluator = createEvaluator(mockPolicy);
      const decision: DecisionBlock = {
        action: 'log',
        scope: 'tool.call',
        threat_id: 'none',
        matched_on: 'none',
        reason: 'call_tool decision fixture',
        context: { tool: 'read_file' },
      };

      const result = evaluator.evaluate(decision);
      expect(result).toBeDefined();
      expect(result.action).toBeDefined();
      expect(result.reason).toBeDefined();
    });

    it('should check if action should be blocked', () => {
      const evaluator = createEvaluator(mockPolicy);
      const decision: DecisionBlock = {
        action: 'log',
        scope: 'tool.call',
        threat_id: 'none',
        matched_on: 'none',
        reason: 'call_tool decision fixture',
        context: { tool: 'read_file' },
      };

      const shouldBlock = evaluator.shouldBlock(decision);
      expect(typeof shouldBlock).toBe('boolean');
    });

    it('should check if action requires approval', () => {
      const evaluator = createEvaluator(mockPolicy);
      const decision: DecisionBlock = {
        action: 'log',
        scope: 'tool.call',
        threat_id: 'none',
        matched_on: 'none',
        reason: 'call_tool decision fixture',
        context: { tool: 'read_file' },
      };

      const requiresApproval = evaluator.requiresApproval(decision);
      expect(typeof requiresApproval).toBe('boolean');
    });
  });
});
