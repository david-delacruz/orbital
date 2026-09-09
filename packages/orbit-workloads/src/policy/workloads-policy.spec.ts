import { describe, test, expect } from 'vitest';
import { WORKLOADS_POLICY } from './workloads-policy.js';

describe('WORKLOADS_POLICY', () => {
  test('declares exactly the 6 real tool names in allowlists.tools', () => {
    expect(WORKLOADS_POLICY.allowlists?.tools).toEqual([
      'list_pods',
      'list_deployments',
      'list_events',
      'read_pod_logs',
      'list_role_bindings',
      'list_cluster_role_bindings',
    ]);
  });

  test('declares the network egress allowlist (Helm-values fragment for Phase 4)', () => {
    expect(WORKLOADS_POLICY.allowlists?.egress).toEqual(['models.local', 'models.byo']);
  });

  test('contains the WL-001 oversized-log-tail threat definition', () => {
    const threat = WORKLOADS_POLICY.threats.find((t) => t.id === 'WL-001');
    expect(threat).toMatchObject({
      category: 'excessive-read-scope',
      action: 'log',
      match: { tool: { type: 'pattern', patterns: ['read_pod_logs'] } },
    });
  });
});
