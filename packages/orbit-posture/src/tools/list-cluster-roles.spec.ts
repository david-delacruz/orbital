import { describe, test, expect, vi } from 'vitest';
import type { RbacAuthorizationV1Api, V1ClusterRoleList } from '@kubernetes/client-node';
import { createListClusterRolesTool } from './list-cluster-roles.js';

function fakeRbac(list: V1ClusterRoleList): RbacAuthorizationV1Api {
  return { listClusterRole: vi.fn().mockResolvedValue(list) } as unknown as RbacAuthorizationV1Api;
}

const SAMPLE_LIST: V1ClusterRoleList = {
  items: [
    {
      metadata: { name: 'cluster-admin', labels: { 'kubernetes.io/bootstrapping': 'rbac-defaults' } },
      rules: [
        { apiGroups: ['*'], resources: ['*'], verbs: ['*'] },
        { apiGroups: [''], resources: ['configmaps'], verbs: ['*'] },
      ],
    },
  ],
} as unknown as V1ClusterRoleList;

describe('list_cluster_roles tool', () => {
  test('maps a fake V1ClusterRole with a wildcard-resources rule and a wildcard-verbs rule, both round-tripping into rules', async () => {
    const tool = createListClusterRolesTool(fakeRbac(SAMPLE_LIST));
    const result = await tool.execute({});
    const parsed = JSON.parse(result);
    expect(parsed.clusterRoles).toHaveLength(1);
    expect(parsed.clusterRoles[0]).toMatchObject({
      name: 'cluster-admin',
      labels: { 'kubernetes.io/bootstrapping': 'rbac-defaults' },
      rules: [
        { apiGroups: ['*'], resources: ['*'], verbs: ['*'] },
        { apiGroups: [''], resources: ['configmaps'], verbs: ['*'] },
      ],
    });
    expect(parsed.clusterRoles[0].namespace).toBeUndefined();
  });

  test('calls the underlying API with no arguments (cluster-scoped)', async () => {
    const rbac = fakeRbac(SAMPLE_LIST);
    const tool = createListClusterRolesTool(rbac);
    await tool.execute({});
    expect(rbac.listClusterRole).toHaveBeenCalledWith({});
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const rbac = {
      listClusterRole: vi.fn().mockRejectedValue(new Error('clusterroles is forbidden')),
    } as unknown as RbacAuthorizationV1Api;
    const tool = createListClusterRolesTool(rbac);
    const result = await tool.execute({});
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_cluster_roles' });
    expect(parsed.message).toContain('forbidden');
  });

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const rbac = {
        listClusterRole: vi.fn().mockRejectedValue(new Error('clusterroles is forbidden')),
      } as unknown as RbacAuthorizationV1Api;
      const tool = createListClusterRolesTool(rbac);
      await tool.execute({});
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('list_cluster_roles');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('forbidden');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct (no required fields, cluster-scoped)', () => {
    const tool = createListClusterRolesTool(fakeRbac(SAMPLE_LIST));
    expect(tool.name).toBe('list_cluster_roles');
    expect(tool.inputSchema).toEqual({ type: 'object', properties: {} });
  });
});
