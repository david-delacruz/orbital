import { describe, it, expect } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import type { CoreV1Api, AppsV1Api, RbacAuthorizationV1Api } from '@kubernetes/client-node';
import {
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '../tools/index.js';
import { WORKLOADS_POLICY } from './workloads-policy.js';

const fakeCore = {} as CoreV1Api;
const fakeApps = {} as AppsV1Api;
const fakeRbac = {} as RbacAuthorizationV1Api;

describe('allowlist closure', () => {
  it('registry tool names exactly equal the policy allowlist (Provable Property 4)', () => {
    const registry = new ToolRegistry([
      createListPodsTool(fakeCore), createListDeploymentsTool(fakeApps),
      createListEventsTool(fakeCore), createReadPodLogsTool(fakeCore),
      createListRoleBindingsTool(fakeRbac), createListClusterRoleBindingsTool(fakeRbac),
    ]);
    const registryNames = new Set(registry.toSpecs().map((s) => s.name));
    const policyNames = new Set(WORKLOADS_POLICY.allowlists?.tools as string[]);
    expect(registryNames).toEqual(policyNames);
  });
});
