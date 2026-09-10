import type { PolicyArtifact } from '@orbital/core';

/**
 * Helm-values.yaml-shaped policy fragment for the network orbit. `allowlists.tools` is
 * enforced structurally by which handlers are ever constructed into the orbit's
 * ToolRegistry (PolicyEvaluator itself is a threat-detection, default-allow engine, not a
 * default-deny allowlist engine — mirrors workloads-policy.ts's own documented reasoning).
 * `allowlists.egress` documents the two model endpoints for Phase 4's real NetworkPolicy to
 * consume; it is not runtime-enforced in Phase 1. `threats` starts empty: orbit-workloads'
 * one entry (WL-001) was tied to a `read_pod_logs`-specific oversized-tail clamp that has no
 * equivalent in this orbit's 2 tools — add a real, exercised threat definition here only when
 * a genuine network-orbit-specific clamp exists to log.
 */
export const NETWORK_POLICY: PolicyArtifact = {
  metadata: {
    name: 'network-orbit-policy',
    version: '0.1.0',
    description: 'Read-only network orbit tool allowlist and egress allowlist (Phase 1 fragment; consumed by Phase 4 Helm values).',
  },
  policy: {
    purpose: 'Constrain the network orbit to its 2 read-only tools and the 2 model endpoints.',
    scope: ['tool.call', 'network.egress'],
    enforcement_priority: ['block', 'require_approval', 'log'],
  },
  threats: [],
  allowlists: {
    tools: ['list_network_policies', 'list_services'],
    egress: ['models.local', 'models.byo'],
  },
};
