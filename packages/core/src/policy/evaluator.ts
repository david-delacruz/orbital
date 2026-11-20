// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/evaluator/src/index.ts
/**
 * evaluator (ported from shield's decision-evaluator package)
 *
 * Runtime policy evaluation library for SHIELD
 * Implements deterministic "most restrictive wins" logic
 */

import { z } from 'zod';
import type { DecisionBlock } from './decision-block.js';

export type EnforcementAction = 'block' | 'require_approval' | 'log' | 'allow';

export interface PolicyDecision {
  action: EnforcementAction;
  threatId?: string;
  reason: string;
  threat?: ThreatDefinition;
}

export interface ThreatDefinition {
  id: string;
  category: string;
  severity: string;
  action: EnforcementAction;
  description: string;
  match: Record<string, unknown>;
}

export interface PolicyArtifact {
  metadata?: {
    name?: string;
    version?: string;
    description?: string;
  };
  policy?: {
    purpose?: string;
    scope?: string[];
    enforcement_priority?: string[];
  };
  threats: Array<ThreatDefinition>;
  decision_tree?: {
    by_scope?: Record<string, ThreatDefinition[]>;
    by_match_rule?: Record<string, ThreatDefinition[]>;
    by_severity?: Record<string, ThreatDefinition[]>;
  };
  allowlists?: Record<string, unknown>;
}

/**
 * Validates the shape of a `PolicyArtifact` loaded from an external source (a Helm-mounted
 * ConfigMap file, at process startup — see `packages/orchestrator/src/load-config.ts`). Exists
 * because a wrong-shape-but-valid-JSON policy file has no other guard: `PolicyEvaluator`'s
 * `findMatchingThreats()`/`findThreatById()` assume `threats` is an array and throw a bare
 * `TypeError` otherwise, which `TrustedToolRegistry.dispatch()`'s fail-closed empty `catch {}`
 * (intentional Phase 0/1 security design, not touched here) turns into every tool call being
 * silently denied forever with zero log signal. Call `.parse()` at the load boundary so a bad
 * file fails loudly at startup instead. Mirrors this package's other externally-loaded shapes
 * (see `verdict/verdict.ts`'s `VerdictSchema`).
 */
export const ThreatDefinitionSchema = z.object({
  id: z.string(),
  category: z.string(),
  severity: z.string(),
  action: z.enum(['block', 'require_approval', 'log', 'allow']),
  description: z.string(),
  match: z.record(z.string(), z.unknown()),
}) satisfies z.ZodType<ThreatDefinition>;

export const PolicyArtifactSchema = z.object({
  metadata: z
    .object({
      name: z.string().optional(),
      version: z.string().optional(),
      description: z.string().optional(),
    })
    .optional(),
  policy: z
    .object({
      purpose: z.string().optional(),
      scope: z.array(z.string()).optional(),
      enforcement_priority: z.array(z.string()).optional(),
    })
    .optional(),
  threats: z.array(ThreatDefinitionSchema).min(1, 'threats must be a non-empty array'),
  decision_tree: z
    .object({
      by_scope: z.record(z.string(), z.array(ThreatDefinitionSchema)).optional(),
      by_match_rule: z.record(z.string(), z.array(ThreatDefinitionSchema)).optional(),
      by_severity: z.record(z.string(), z.array(ThreatDefinitionSchema)).optional(),
    })
    .optional(),
  allowlists: z.record(z.string(), z.unknown()).optional(),
}) satisfies z.ZodType<PolicyArtifact>;

/**
 * Policy evaluator class
 */
export class PolicyEvaluator {
  private policy: PolicyArtifact;

  constructor(policy: PolicyArtifact) {
    this.policy = policy;
  }

  /**
   * Evaluate a decision block against the policy
   * Returns the most restrictive action (block > require_approval > log > allow)
   *
   * Evaluation logic (fail-safe):
   * 1. If agent says block, always respect it (fail-safe)
   * 2. Check if threat exists in policy by threat_id
   * 3. If threat exists, policy overrides agent decision if more restrictive
   * 4. Match decision against threat match rules
   * 5. Return most restrictive action
   */
  evaluate(decision: DecisionBlock): PolicyDecision {
    // Fail-safe: If agent says block, always respect it
    if (decision.action === 'block') {
      const threat = this.findThreatById(decision.threat_id);
      return {
        action: 'block',
        threatId: decision.threat_id !== 'none' ? decision.threat_id : undefined,
        reason: decision.reason || 'Action blocked by agent',
        threat,
      };
    }

    // Find matching threats
    const matchingThreats = this.findMatchingThreats(decision);

    if (matchingThreats.length === 0) {
      // No matching threats, use agent decision
      return {
        action: decision.action === 'log' ? 'log' : 'allow',
        reason: decision.reason || 'No matching threats found',
      };
    }

    // Find most restrictive action
    const mostRestrictive = this.getMostRestrictiveAction(matchingThreats);

    // Policy can override agent decision if more restrictive
    const agentAction = this.actionToEnforcementAction(decision.action);
    const finalAction = this.compareActions(agentAction, mostRestrictive.action);

    return {
      action: finalAction,
      threatId: mostRestrictive.id,
      reason: mostRestrictive.description || decision.reason,
      threat: mostRestrictive,
    };
  }

  /**
   * Find threat by ID
   */
  private findThreatById(threatId: string): ThreatDefinition | undefined {
    if (threatId === 'none' || !threatId) {
      return undefined;
    }
    return this.policy.threats.find((t) => t.id === threatId);
  }

  /**
   * Find threats matching the decision block
   */
  private findMatchingThreats(decision: DecisionBlock): ThreatDefinition[] {
    const matches: ThreatDefinition[] = [];

    // Check by scope first (most efficient)
    if (this.policy.decision_tree?.by_scope?.[decision.scope]) {
      for (const threat of this.policy.decision_tree.by_scope[decision.scope]) {
        if (this.matchesThreat(decision, threat)) {
          matches.push(threat);
        }
      }
    }

    // Also check all threats if no scope match
    if (matches.length === 0) {
      for (const threat of this.policy.threats) {
        if (this.matchesThreat(decision, threat)) {
          matches.push(threat);
        }
      }
    }

    return matches;
  }

  /**
   * Check if decision matches threat match rules
   */
  private matchesThreat(decision: DecisionBlock, threat: ThreatDefinition): boolean {
    // If threat_id matches, it's a match
    if (decision.threat_id !== 'none' && decision.threat_id === threat.id) {
      return true;
    }

    // Check if matched_on value matches threat match rules
    if (decision.matched_on !== 'none' && threat.match) {
      // Parse matched_on (format: "rule_name: value" or just "value")
      const matchedParts = decision.matched_on.split(':').map((s) => s.trim());
      const ruleName = matchedParts.length > 1 ? matchedParts[0] : null;
      const matchedValue =
        matchedParts.length > 1 ? matchedParts.slice(1).join(':') : matchedParts[0];

      // Check if any match rule in threat matches
      for (const [ruleKey, ruleValue] of Object.entries(threat.match)) {
        if (ruleName && ruleKey !== ruleName) {
          continue;
        }

        // Match based on rule type
        if (this.matchRuleValue(ruleValue, matchedValue, decision.context)) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Match rule value against decision context
   */
  private matchRuleValue(
    ruleValue: unknown,
    matchedValue: string,
    context?: Record<string, unknown>
  ): boolean {
    if (typeof ruleValue === 'boolean' && ruleValue === true) {
      // Boolean rule matches if value is truthy
      return matchedValue === 'true' || matchedValue === '1';
    }

    if (typeof ruleValue === 'object' && ruleValue !== null) {
      const rule = ruleValue as { type?: string; patterns?: string[]; value?: unknown };

      if (rule.type === 'pattern' && Array.isArray(rule.patterns)) {
        // Pattern matching
        for (const pattern of rule.patterns) {
          if (this.matchPattern(pattern, matchedValue, context)) {
            return true;
          }
        }
      }

      if (rule.type === 'boolean' && rule.value === true) {
        return matchedValue === 'true' || matchedValue === '1';
      }
    }

    // String equality match
    if (typeof ruleValue === 'string') {
      return ruleValue === matchedValue;
    }

    return false;
  }

  /**
   * Match pattern (supports wildcards and prefix matching)
   */
  private matchPattern(pattern: string, value: string, context?: Record<string, unknown>): boolean {
    // Exact match
    if (pattern === value) {
      return true;
    }

    // Wildcard match (*.example.com)
    if (pattern.includes('*')) {
      const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
      return regex.test(value);
    }

    // Prefix match (prod/)
    if (value.startsWith(pattern)) {
      return true;
    }

    // Context-based matching
    if (context) {
      // Check if pattern matches any context value
      for (const ctxValue of Object.values(context)) {
        if (typeof ctxValue === 'string' && this.matchPattern(pattern, ctxValue)) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Get most restrictive action from threats
   */
  private getMostRestrictiveAction(threats: ThreatDefinition[]): ThreatDefinition {
    // Sort by action priority: block > require_approval > log > allow
    const priority: Record<EnforcementAction, number> = {
      block: 4,
      require_approval: 3,
      log: 2,
      allow: 1,
    };

    return threats.reduce((mostRestrictive, threat) => {
      const threatPriority = priority[threat.action] || 0;
      const currentPriority = priority[mostRestrictive.action] || 0;
      return threatPriority > currentPriority ? threat : mostRestrictive;
    });
  }

  /**
   * Compare two actions and return the more restrictive one
   */
  private compareActions(
    action1: EnforcementAction,
    action2: EnforcementAction
  ): EnforcementAction {
    const priority: Record<EnforcementAction, number> = {
      block: 4,
      require_approval: 3,
      log: 2,
      allow: 1,
    };

    return priority[action1] > priority[action2] ? action1 : action2;
  }

  /**
   * Convert decision action to enforcement action
   */
  private actionToEnforcementAction(action: string): EnforcementAction {
    if (action === 'block') return 'block';
    if (action === 'require_approval') return 'require_approval';
    if (action === 'log') return 'log';
    return 'allow';
  }

  /**
   * Check if an action should be blocked
   */
  shouldBlock(decision: DecisionBlock): boolean {
    const result = this.evaluate(decision);
    return result.action === 'block';
  }

  /**
   * Check if an action requires approval
   */
  requiresApproval(decision: DecisionBlock): boolean {
    const result = this.evaluate(decision);
    return result.action === 'require_approval';
  }
}

/**
 * Create a policy evaluator from a compiled policy artifact
 */
export function createEvaluator(policy: PolicyArtifact): PolicyEvaluator {
  return new PolicyEvaluator(policy);
}
