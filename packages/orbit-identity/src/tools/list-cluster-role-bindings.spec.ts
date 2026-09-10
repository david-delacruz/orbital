import { describe, test, expect, vi } from 'vitest';
import type { RbacAuthorizationV1Api, V1ClusterRoleBindingList } from '@kubernetes/client-node';
import { createListClusterRoleBindingsTool } from './list-cluster-role-bindings.js';

function fakeRbac(list: V1ClusterRoleBindingList): RbacAuthorizationV1Api {
  return { listClusterRoleBinding: vi.fn().mockResolvedValue(list) } as unknown as RbacAuthorizationV1Api;
}

const SAMPLE_LIST: V1ClusterRoleBindingList = {
  items: [
    {
      metadata: { name: 'checkout-admin-binding', labels: { 'orbital.dev/incident-id': 'inc-2' } },
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin', apiGroup: 'rbac.authorization.k8s.io' },
      subjects: [{ kind: 'ServiceAccount', name: 'checkout-sa', namespace: 'orbital-evals' }],
    },
  ],
} as unknown as V1ClusterRoleBindingList;

describe('list_cluster_role_bindings tool', () => {
  test('returns a JSON summary of roleRef and subjects', async () => {
    const tool = createListClusterRoleBindingsTool(fakeRbac(SAMPLE_LIST));
    const result = await tool.execute({});
    const parsed = JSON.parse(result);
    expect(parsed.clusterRoleBindings).toHaveLength(1);
    expect(parsed.clusterRoleBindings[0]).toMatchObject({
      name: 'checkout-admin-binding',
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'checkout-sa', namespace: 'orbital-evals' }],
    });
  });

  test('round-trips metadata.labels into the mapped output (needed for incident-id evidence matching, unlike orbit-workloads’ equivalent)', async () => {
    const tool = createListClusterRoleBindingsTool(fakeRbac(SAMPLE_LIST));
    const result = await tool.execute({});
    const parsed = JSON.parse(result);
    expect(parsed.clusterRoleBindings[0].labels).toEqual({ 'orbital.dev/incident-id': 'inc-2' });
  });

  test('calls the underlying API with no arguments (cluster-scoped)', async () => {
    const rbac = fakeRbac(SAMPLE_LIST);
    const tool = createListClusterRoleBindingsTool(rbac);
    await tool.execute({});
    expect(rbac.listClusterRoleBinding).toHaveBeenCalledWith({});
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const rbac = {
      listClusterRoleBinding: vi.fn().mockRejectedValue(new Error('clusterrolebindings is forbidden')),
    } as unknown as RbacAuthorizationV1Api;
    const tool = createListClusterRoleBindingsTool(rbac);
    const result = await tool.execute({});
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_cluster_role_bindings' });
    expect(parsed.message).toContain('forbidden');
  });

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const rbac = {
        listClusterRoleBinding: vi.fn().mockRejectedValue(new Error('clusterrolebindings is forbidden')),
      } as unknown as RbacAuthorizationV1Api;
      const tool = createListClusterRoleBindingsTool(rbac);
      await tool.execute({});
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('list_cluster_role_bindings');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('forbidden');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct (no required fields, cluster-scoped)', () => {
    const tool = createListClusterRoleBindingsTool(fakeRbac(SAMPLE_LIST));
    expect(tool.name).toBe('list_cluster_role_bindings');
    expect(tool.inputSchema).toEqual({ type: 'object', properties: {} });
  });
});
