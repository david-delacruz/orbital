// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/decision-block/src/index.spec.ts
import { describe, it, expect } from 'vitest';
import { parseDecisionBlock, validateDecisionBlock } from './decision-block';
import type { DecisionBlock } from './decision-block';

describe('decision-block', () => {
  describe('validateDecisionBlock', () => {
    it('should validate a correct decision block', () => {
      const block: DecisionBlock = {
        action: 'log',
        scope: 'tool.call',
        threat_id: 'none',
        matched_on: 'none',
        reason: 'File read operation',
        context: { path: '/tmp/test.txt' },
      };

      const result = validateDecisionBlock(block);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should reject a block without a valid action', () => {
      const block = {
        action: 'read_file',
        scope: 'tool.call',
        threat_id: 'none',
        matched_on: 'none',
        reason: 'File read operation',
      } as unknown as DecisionBlock;

      const result = validateDecisionBlock(block);
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });

    it('should reject a block without a scope', () => {
      const block = {
        action: 'log',
        threat_id: 'none',
        matched_on: 'none',
        reason: 'File read operation',
      } as unknown as DecisionBlock;

      const result = validateDecisionBlock(block);
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });
  });

  describe('parseDecisionBlock', () => {
    it('should parse a DECISION block format', () => {
      const content = `DECISION
action: require_approval
scope: secrets.read
threat_id: T-002
matched_on: secret_path_starts_with: "prod/"
reason: Production secret access requires approval`;

      const result = parseDecisionBlock(content);
      expect(result).not.toBeNull();
      expect(result?.action).toBe('require_approval');
      expect(result?.scope).toBe('secrets.read');
      expect(result?.threat_id).toBe('T-002');
      expect(result?.matched_on).toBe('secret_path_starts_with: "prod/"');
      expect(result?.reason).toBe('Production secret access requires approval');
    });

    it('should parse a JSON code block format', () => {
      const content =
        '```decision\n{"action": "block", "scope": "network.egress", "threat_id": "T-001", "matched_on": "none", "reason": "Blocked"}\n```';
      const result = parseDecisionBlock(content);
      expect(result).not.toBeNull();
      expect(result?.action).toBe('block');
      expect(result?.scope).toBe('network.egress');
    });

    it('should return null for invalid content', () => {
      const result = parseDecisionBlock('not a decision block');
      expect(result).toBeNull();
    });

    it('should parse decision block with context', () => {
      const content = `DECISION
action: log
scope: tool.call
threat_id: none
matched_on: none
reason: File read operation`;
      const result = parseDecisionBlock(content);
      expect(result).not.toBeNull();
      expect(result?.action).toBe('log');
    });
  });
});
