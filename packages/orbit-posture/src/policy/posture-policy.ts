import type { PolicyArtifact } from '@orbital/core';

/**
 * Helm-values.yaml-shaped policy fragment for the posture orbit. `allowlists.tools` is
 * enforced structurally by which handlers are ever constructed into the orbit's
 * ToolRegistry (PolicyEvaluator itself is a threat-detection, default-allow engine, not a
 * default-deny allowlist engine — mirrors identity-policy.ts/network-policy.ts's own
 * documented reasoning). `allowlists.egress` documents the two model endpoints for Phase 4's
 * real NetworkPolicy to consume; it is not runtime-enforced in Phase 1. `threats` starts
 * empty: no posture-orbit-specific clamp exists yet to log — add a real, exercised threat
 * definition here only when one does.
 */
export const POSTURE_POLICY: PolicyArtifact = {
  metadata: {
    name: 'posture-orbit-policy',
    version: '0.1.0',
    description: 'Read-only posture orbit tool allowlist and egress allowlist (Phase 1 fragment; consumed by Phase 4 Helm values).',
  },
  policy: {
    purpose: 'Constrain the posture orbit to its 5 read-only tools and the 2 model endpoints.',
    scope: ['tool.call', 'network.egress'],
    enforcement_priority: ['block', 'require_approval', 'log'],
  },
  threats: [],
  allowlists: {
    tools: [
      'list_pods',
      'list_role_bindings',
      'list_roles',
      'list_cluster_roles',
      'list_network_policies',
    ],
    egress: ['models.local', 'models.byo'],
  },
};
