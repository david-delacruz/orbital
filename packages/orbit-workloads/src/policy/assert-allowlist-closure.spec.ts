import { describe, it, expect } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import {
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '../tools/index.js';
import { WORKLOADS_POLICY } from './workloads-policy.js';

describe('allowlist closure', () => {
  it('registry tool names exactly equal the policy allowlist (Provable Property 4)', () => {
    const registry = new ToolRegistry([
      createListPodsTool({} as any), createListDeploymentsTool({} as any),
      createListEventsTool({} as any), createReadPodLogsTool({} as any),
      createListRoleBindingsTool({} as any), createListClusterRoleBindingsTool({} as any),
    ]);
    const registryNames = new Set(registry.toSpecs().map((s) => s.name));
    const policyNames = new Set(WORKLOADS_POLICY.allowlists?.tools as string[]);
    expect(registryNames).toEqual(policyNames);
  });
});
