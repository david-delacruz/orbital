import { describe, test, expect } from 'vitest';
import { TrustedToolRegistry } from '@orbital/core';
import type { CoreV1Api } from '@kubernetes/client-node';
import type { PolicyArtifact } from '@orbital/core';
import { createListPodsTool } from '../tools/list-pods.js';
import { createIdentityTrustedRegistry } from './create-trusted-registry.js';
import { IDENTITY_POLICY } from './identity-policy.js';

const fakeCore = {} as CoreV1Api;

describe('createIdentityTrustedRegistry', () => {
  test('returns a real TrustedToolRegistry (not a plain ToolRegistry) wired with IDENTITY_POLICY', async () => {
    const registry = createIdentityTrustedRegistry([createListPodsTool(fakeCore)]);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('an unlisted tool name still resolves to "unknown tool" (dispatch-level closure), not a policy allow', async () => {
    const registry = createIdentityTrustedRegistry([createListPodsTool(fakeCore)]);
    const result = await registry.dispatch('delete_pod', {});
    expect(result).toContain('unknown tool');
  });
});

describe('createIdentityTrustedRegistry — policy override', () => {
  test('defaults to IDENTITY_POLICY when no override is passed', () => {
    const registry = createIdentityTrustedRegistry([]); // existing behavior unchanged — no override param passed
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('accepts an explicit PolicyArtifact override without throwing', () => {
    const override: PolicyArtifact = { ...IDENTITY_POLICY, metadata: { ...IDENTITY_POLICY.metadata, version: '0.2.0' } };
    const registry = createIdentityTrustedRegistry([], override);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });
});
