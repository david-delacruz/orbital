import type { PolicyArtifact } from '@orbital/core';

/**
 * Helm-values.yaml-shaped policy fragment for the workloads orbit. `allowlists.tools` is
 * enforced structurally by which handlers are ever constructed into the orbit's
 * ToolRegistry (PolicyEvaluator itself is a threat-detection, default-allow engine, not a
 * default-deny allowlist engine — see this plan's Plan-vs-Code Gaps). `allowlists.egress`
 * documents the two model endpoints for Phase 4's real NetworkPolicy to consume; it is not
 * runtime-enforced in Phase 2. `threats` contains one real, exercised threat definition
 * proving PolicyEvaluator is genuinely wired, not merely imported.
 */
export const WORKLOADS_POLICY: PolicyArtifact = {
  metadata: {
    name: 'workloads-orbit-policy',
    version: '0.1.0',
    description: 'Read-only workloads orbit tool allowlist and egress allowlist (Phase 2 fragment; consumed by Phase 4 Helm values).',
  },
  policy: {
    purpose: 'Constrain the workloads orbit to its 6 read-only tools and the 2 model endpoints.',
    scope: ['tool.call', 'network.egress'],
    enforcement_priority: ['block', 'require_approval', 'log'],
  },
  threats: [
    {
      id: 'WL-001',
      category: 'excessive-read-scope',
      severity: 'low',
      action: 'log',
      description: 'read_pod_logs requested more than the 500-line hard cap (clamped in code; logged for audit visibility).',
      match: { tool: { type: 'pattern', patterns: ['read_pod_logs'] } },
    },
  ],
  allowlists: {
    tools: [
      'list_pods',
      'list_deployments',
      'list_events',
      'read_pod_logs',
      'list_role_bindings',
      'list_cluster_role_bindings',
    ],
    egress: ['models.local', 'models.byo'],
  },
};
