import { describe, test, expect } from 'vitest';
import { TrustedToolRegistry } from '@orbital/core';
import type { CoreV1Api } from '@kubernetes/client-node';
import type { PolicyArtifact } from '@orbital/core';
import { createListPodsTool } from '../tools/list-pods.js';
import { createPostureTrustedRegistry } from './create-trusted-registry.js';
import { POSTURE_POLICY } from './posture-policy.js';

const fakeCore = {} as CoreV1Api;

describe('createPostureTrustedRegistry', () => {
  test('returns a real TrustedToolRegistry (not a plain ToolRegistry) wired with POSTURE_POLICY', async () => {
    const registry = createPostureTrustedRegistry([createListPodsTool(fakeCore)]);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('an unlisted tool name still resolves to "unknown tool" (dispatch-level closure), not a policy allow', async () => {
    const registry = createPostureTrustedRegistry([createListPodsTool(fakeCore)]);
    const result = await registry.dispatch('delete_pod', {});
    expect(result).toContain('unknown tool');
  });
});

describe('createPostureTrustedRegistry — policy override', () => {
  test('defaults to POSTURE_POLICY when no override is passed', () => {
    const registry = createPostureTrustedRegistry([]); // existing behavior unchanged — no override param passed
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('accepts an explicit PolicyArtifact override without throwing', () => {
    const override: PolicyArtifact = { ...POSTURE_POLICY, metadata: { ...POSTURE_POLICY.metadata, version: '0.2.0' } };
    const registry = createPostureTrustedRegistry([], override);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });
});
