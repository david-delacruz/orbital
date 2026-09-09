import { describe, it, expect } from 'vitest';
import { ToolRegistry, containsWriteVerb } from '@orbital/core';
import type { CoreV1Api, AppsV1Api, RbacAuthorizationV1Api } from '@kubernetes/client-node';
import {
  createListPodsTool,
  createListDeploymentsTool,
  createListEventsTool,
  createReadPodLogsTool,
  createListRoleBindingsTool,
  createListClusterRoleBindingsTool,
} from './index.js';

/**
 * Closes the gap documented in docs/decisions/0001-runtime-and-reuse.md §10: Phase 0's own
 * empty-registry test (packages/core/src/tools/registry-denylist.spec.ts) is permanently
 * vacuous (an empty registry can never fail a "no write verbs" assertion). This is the real,
 * populated-registry version of that contract — see this plan's "Differences From Agreement"
 * for why the closing test lives here, in orbit-workloads, rather than in core itself
 * (core must never depend on orbit-workloads).
 */
describe('orbit-workloads populated ToolRegistry write-verb denylist contract', () => {
  it('exposes no write-verb tool name across all 6 real, registered read-only tools', () => {
    const fakeCore = {} as CoreV1Api;
    const fakeApps = {} as AppsV1Api;
    const fakeRbac = {} as RbacAuthorizationV1Api;

    const registry = new ToolRegistry([
      createListPodsTool(fakeCore),
      createListDeploymentsTool(fakeApps),
      createListEventsTool(fakeCore),
      createReadPodLogsTool(fakeCore),
      createListRoleBindingsTool(fakeRbac),
      createListClusterRoleBindingsTool(fakeRbac),
    ]);

    const names = registry.toSpecs().map((s) => s.name);
    expect(names).toHaveLength(6);
    expect(names).toEqual([
      'list_pods',
      'list_deployments',
      'list_events',
      'read_pod_logs',
      'list_role_bindings',
      'list_cluster_role_bindings',
    ]);

    const violations = names.filter((name) => containsWriteVerb(name));
    expect(violations).toEqual([]);
  });
});
