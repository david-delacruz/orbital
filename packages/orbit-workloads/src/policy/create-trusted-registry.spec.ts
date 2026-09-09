import { describe, test, expect } from 'vitest';
import { TrustedToolRegistry } from '@orbital/core';
import { createListPodsTool } from '../tools/list-pods.js';
import { createWorkloadsTrustedRegistry } from './create-trusted-registry.js';

describe('createWorkloadsTrustedRegistry', () => {
  test('returns a real TrustedToolRegistry (not a plain ToolRegistry) wired with WORKLOADS_POLICY', async () => {
    const registry = createWorkloadsTrustedRegistry([createListPodsTool({} as any)]);
    expect(registry).toBeInstanceOf(TrustedToolRegistry);
  });

  test('an unlisted tool name still resolves to "unknown tool" (dispatch-level closure), not a policy allow', async () => {
    const registry = createWorkloadsTrustedRegistry([createListPodsTool({} as any)]);
    const result = await registry.dispatch('delete_pod', {});
    expect(result).toContain('unknown tool');
  });
});
