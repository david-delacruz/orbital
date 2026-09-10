import { describe, it, expect } from 'vitest';
import { ToolRegistry, containsWriteVerb } from '@orbital/core';
import type { CoreV1Api, RbacAuthorizationV1Api } from '@kubernetes/client-node';
import {
  createListPodsTool,
  createListRoleBindingsTool,
  createListClusterRoleBindingsTool,
  createListRolesTool,
  createListClusterRolesTool,
} from './index.js';

/**
 * Closes the same gap documented in docs/decisions/0001-runtime-and-reuse.md §10 (see
 * packages/orbit-workloads/orbit-network's equivalent spec): an empty-registry test can never
 * fail a "no write verbs" assertion. This is the real, populated-registry version for the
 * identity orbit's 5 registered read-only tools.
 */
describe('orbit-identity populated ToolRegistry write-verb denylist contract', () => {
  it('exposes no write-verb tool name across all 5 real, registered read-only tools', () => {
    const fakeCore = {} as CoreV1Api;
    const fakeRbac = {} as RbacAuthorizationV1Api;

    const registry = new ToolRegistry([
      createListPodsTool(fakeCore),
      createListRoleBindingsTool(fakeRbac),
      createListClusterRoleBindingsTool(fakeRbac),
      createListRolesTool(fakeRbac),
      createListClusterRolesTool(fakeRbac),
    ]);

    const names = registry.toSpecs().map((s) => s.name);
    expect(names).toHaveLength(5);
    expect(names).toEqual([
      'list_pods',
      'list_role_bindings',
      'list_cluster_role_bindings',
      'list_roles',
      'list_cluster_roles',
    ]);

    const violations = names.filter((name) => containsWriteVerb(name));
    expect(violations).toEqual([]);
  });
});
