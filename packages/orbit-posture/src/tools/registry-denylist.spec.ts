import { describe, it, expect } from 'vitest';
import { ToolRegistry, containsWriteVerb } from '@orbital/core';
import type { CoreV1Api, NetworkingV1Api, RbacAuthorizationV1Api } from '@kubernetes/client-node';
import {
  createListPodsTool,
  createListRoleBindingsTool,
  createListRolesTool,
  createListClusterRolesTool,
  createListNetworkPoliciesTool,
} from './index.js';

/**
 * Closes the same gap documented in docs/decisions/0001-runtime-and-reuse.md §10 (see
 * orbit-identity/orbit-network's equivalent spec): an empty-registry test can never fail a "no
 * write verbs" assertion. This is the real, populated-registry version for the posture orbit's
 * 5 registered read-only tools.
 */
describe('orbit-posture populated ToolRegistry write-verb denylist contract', () => {
  it('exposes no write-verb tool name across all 5 real, registered read-only tools', () => {
    const fakeCore = {} as CoreV1Api;
    const fakeRbac = {} as RbacAuthorizationV1Api;
    const fakeNetworking = {} as NetworkingV1Api;

    const registry = new ToolRegistry([
      createListPodsTool(fakeCore),
      createListRoleBindingsTool(fakeRbac),
      createListRolesTool(fakeRbac),
      createListClusterRolesTool(fakeRbac),
      createListNetworkPoliciesTool(fakeNetworking),
    ]);

    const names = registry.toSpecs().map((s) => s.name);
    expect(names).toHaveLength(5);
    expect(names).toEqual([
      'list_pods',
      'list_role_bindings',
      'list_roles',
      'list_cluster_roles',
      'list_network_policies',
    ]);

    const violations = names.filter((name) => containsWriteVerb(name));
    expect(violations).toEqual([]);
  });
});
