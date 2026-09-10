import { describe, test, expect } from 'vitest';
import { NETWORK_POLICY } from './network-policy.js';

describe('NETWORK_POLICY', () => {
  test('declares exactly the 2 real tool names in allowlists.tools', () => {
    expect(NETWORK_POLICY.allowlists?.tools).toEqual(['list_network_policies', 'list_services']);
  });

  test('declares the network egress allowlist (Helm-values fragment for Phase 4)', () => {
    expect(NETWORK_POLICY.allowlists?.egress).toEqual(['models.local', 'models.byo']);
  });

  test('starts with no threats entries (no read_pod_logs-specific clamp applies to this orbit)', () => {
    expect(NETWORK_POLICY.threats).toEqual([]);
  });
});
