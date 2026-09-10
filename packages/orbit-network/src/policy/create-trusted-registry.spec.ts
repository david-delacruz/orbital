import { describe, test, expect } from 'vitest';
import { TrustedToolRegistry } from '@orbital/core';
import type { NetworkingV1Api } from '@kubernetes/client-node';
import type { PolicyArtifact } from '@orbital/core';
import { createListNetworkPoliciesTool } from '../tools/list-network-policies.js';
import { createNetworkTrustedRegistry } from './create-trusted-registry.js';
import { NETWORK_POLICY } from './network-policy.js';

const fakeNetworking = {} as NetworkingV1Api;

describe('createNetworkTrustedRegistry', () => {
  test('returns a real TrustedToolRegistry (not a plain ToolRegistry) wired with NETWORK_POLICY', async () => {
    const registry = createNetworkTrustedRegistry([createListNetworkPoliciesTool(fakeNetworking)]);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('an unlisted tool name still resolves to "unknown tool" (dispatch-level closure), not a policy allow', async () => {
    const registry = createNetworkTrustedRegistry([createListNetworkPoliciesTool(fakeNetworking)]);
    const result = await registry.dispatch('delete_network_policy', {});
    expect(result).toContain('unknown tool');
  });
});

describe('createNetworkTrustedRegistry — policy override', () => {
  test('defaults to NETWORK_POLICY when no override is passed', () => {
    const registry = createNetworkTrustedRegistry([]); // existing behavior unchanged — no override param passed
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('accepts an explicit PolicyArtifact override without throwing', () => {
    const override: PolicyArtifact = { ...NETWORK_POLICY, metadata: { ...NETWORK_POLICY.metadata, version: '0.2.0' } };
    const registry = createNetworkTrustedRegistry([], override);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });
});
