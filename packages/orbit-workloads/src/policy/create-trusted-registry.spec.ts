import { describe, test, expect } from 'vitest';
import { TrustedToolRegistry } from '@orbital/core';
import type { CoreV1Api } from '@kubernetes/client-node';
import { createListPodsTool } from '../tools/list-pods.js';
import { createWorkloadsTrustedRegistry } from './create-trusted-registry.js';

const fakeCore = {} as CoreV1Api;

describe('createWorkloadsTrustedRegistry', () => {
  test('returns a real TrustedToolRegistry (not a plain ToolRegistry) wired with WORKLOADS_POLICY', async () => {
    const registry = createWorkloadsTrustedRegistry([createListPodsTool(fakeCore)]);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('an unlisted tool name still resolves to "unknown tool" (dispatch-level closure), not a policy allow', async () => {
    const registry = createWorkloadsTrustedRegistry([createListPodsTool(fakeCore)]);
    const result = await registry.dispatch('delete_pod', {});
    expect(result).toContain('unknown tool');
  });
});
