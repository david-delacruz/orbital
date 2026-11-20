// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/decision-block/src/index.ts
/**
 * decision-block (ported from shield's decision-block package)
 *
 * Decision block parser and validator for SHIELD policies
 */

/**
 * Decision block format as emitted by agents before executing actions
 * Format matches IDE integration specification
 */
export interface DecisionBlock {
  action: 'log' | 'require_approval' | 'block';
  scope: 'tool.call' | 'network.egress' | 'secrets.read' | 'mcp' | 'skill.execute' | string;
  threat_id: string | 'none';
  matched_on: string | 'none';
  reason: string;
  // Optional context for tool calls
  context?: {
    tool?: string;
    path?: string;
    domain?: string;
    server?: string;
    [key: string]: unknown;
  };
}

/**
 * Parse a decision block from markdown or text content
 * Supports two formats:
 * 1. DECISION block format (from IDE integration spec):
 *    DECISION
 *    action: log
 *    scope: tool.call
 *    ...
 *
 * 2. JSON code block format:
 *    ```decision
 *    {"action": "log", ...}
 *    ```
 */
export function parseDecisionBlock(content: string): DecisionBlock | null {
  if (!content || typeof content !== 'string') {
    return null;
  }

  // Try parsing DECISION block format (from IDE integration spec)
  const decisionMatch = content.match(/DECISION\s*\n([\s\S]*?)(?=\n\n|$|```)/);
  if (decisionMatch) {
    const lines = decisionMatch[1].split('\n').filter((line) => line.trim());
    const decision: Partial<Record<keyof DecisionBlock, string>> = {};

    for (const line of lines) {
      const colonIndex = line.indexOf(':');
      if (colonIndex === -1) continue;

      const key = line.substring(0, colonIndex).trim();
      const value = line.substring(colonIndex + 1).trim();

      if (
        key === 'action' ||
        key === 'scope' ||
        key === 'threat_id' ||
        key === 'matched_on' ||
        key === 'reason'
      ) {
        decision[key] = value;
      }
    }

    // Validate required fields
    if (
      decision.action &&
      decision.scope &&
      decision.threat_id !== undefined &&
      decision.matched_on !== undefined &&
      decision.reason
    ) {
      return decision as DecisionBlock;
    }
  }

  // Try parsing JSON code block format
  const jsonMatch =
    content.match(/```decision\s*\n([\s\S]*?)\n```/) ||
    content.match(/```json\s*\n([\s\S]*?)\n```/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1].trim());
      if (
        parsed.action &&
        parsed.scope &&
        parsed.threat_id !== undefined &&
        parsed.matched_on !== undefined &&
        parsed.reason
      ) {
        return parsed as DecisionBlock;
      }
    } catch {
      // Invalid JSON, continue to return null
    }
  }

  return null;
}

/**
 * Validate a decision block structure
 */
export function validateDecisionBlock(block: DecisionBlock): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!block.action || !['log', 'require_approval', 'block'].includes(block.action)) {
    errors.push('Decision block must have a valid action field (log, require_approval, or block)');
  }

  if (!block.scope || typeof block.scope !== 'string') {
    errors.push('Decision block must have a scope field');
  }

  if (block.threat_id === undefined || block.threat_id === null) {
    errors.push('Decision block must have a threat_id field (use "none" if no threat)');
  }

  if (block.matched_on === undefined || block.matched_on === null) {
    errors.push('Decision block must have a matched_on field (use "none" if no match)');
  }

  if (!block.reason || typeof block.reason !== 'string') {
    errors.push('Decision block must have a reason field');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
