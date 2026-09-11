import { describe, test, expect } from 'vitest';
import { POSTURE_POLICY } from './posture-policy.js';

describe('POSTURE_POLICY', () => {
  test('declares exactly the 5 real tool names in allowlists.tools', () => {
    expect(POSTURE_POLICY.allowlists?.tools).toEqual([
      'list_pods',
      'list_role_bindings',
      'list_roles',
      'list_cluster_roles',
      'list_network_policies',
    ]);
  });

  test('declares the posture egress allowlist (Helm-values fragment for Phase 4)', () => {
    expect(POSTURE_POLICY.allowlists?.egress).toEqual(['models.local', 'models.byo']);
  });

  test('starts with no threats entries', () => {
    expect(POSTURE_POLICY.threats).toEqual([]);
  });

  test('names the policy posture-orbit-policy', () => {
    expect(POSTURE_POLICY.metadata?.name).toBe('posture-orbit-policy');
  });
});
