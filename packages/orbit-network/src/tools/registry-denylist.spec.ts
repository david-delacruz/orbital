import { describe, it, expect } from 'vitest';
import { ToolRegistry, containsWriteVerb } from '@orbital/core';
import type { CoreV1Api, NetworkingV1Api } from '@kubernetes/client-node';
import { createListNetworkPoliciesTool, createListServicesTool } from './index.js';

/**
 * Closes the same gap documented in docs/decisions/0001-runtime-and-reuse.md §10 (see
 * packages/orbit-workloads' equivalent spec): an empty-registry test can never fail a
 * "no write verbs" assertion. This is the real, populated-registry version for the network
 * orbit's 2 registered read-only tools.
 */
describe('orbit-network populated ToolRegistry write-verb denylist contract', () => {
  it('exposes no write-verb tool name across both real, registered read-only tools', () => {
    const fakeNetworking = {} as NetworkingV1Api;
    const fakeCore = {} as CoreV1Api;

    const registry = new ToolRegistry([
      createListNetworkPoliciesTool(fakeNetworking),
      createListServicesTool(fakeCore),
    ]);

    const names = registry.toSpecs().map((s) => s.name);
    expect(names).toHaveLength(2);
    expect(names).toEqual(['list_network_policies', 'list_services']);

    const violations = names.filter((name) => containsWriteVerb(name));
    expect(violations).toEqual([]);
  });
});
