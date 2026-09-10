import { describe, test, expect } from 'vitest';
import { IDENTITY_POLICY } from './identity-policy.js';

describe('IDENTITY_POLICY', () => {
  test('declares exactly the 5 real tool names in allowlists.tools', () => {
    expect(IDENTITY_POLICY.allowlists?.tools).toEqual([
      'list_pods',
      'list_role_bindings',
      'list_cluster_role_bindings',
      'list_roles',
      'list_cluster_roles',
    ]);
  });

  test('declares the identity egress allowlist (Helm-values fragment for Phase 4)', () => {
    expect(IDENTITY_POLICY.allowlists?.egress).toEqual(['models.local', 'models.byo']);
  });

  test('starts with no threats entries', () => {
    expect(IDENTITY_POLICY.threats).toEqual([]);
  });

  test('names the policy identity-orbit-policy', () => {
    expect(IDENTITY_POLICY.metadata?.name).toBe('identity-orbit-policy');
  });
});
