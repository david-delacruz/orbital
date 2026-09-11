import { describe, test, expect, vi } from 'vitest';
import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import { ApiException } from '@kubernetes/client-node';
import type { RemediationAction } from '@orbital/core';
import { executeDeleteResource } from './execute-delete-resource.js';

function fakeRbac(overrides: Partial<RbacAuthorizationV1Api> = {}): RbacAuthorizationV1Api {
  return {
    readNamespacedRoleBinding: vi.fn(),
    deleteNamespacedRoleBinding: vi.fn(),
    readClusterRoleBinding: vi.fn(),
    deleteClusterRoleBinding: vi.fn(),
    ...overrides,
  } as unknown as RbacAuthorizationV1Api;
}

const roleBindingAction: RemediationAction = {
  type: 'DeleteResource', resourceKind: 'RoleBinding', name: 'evil-binding', namespace: 'ns1',
};
const clusterRoleBindingAction: RemediationAction = {
  type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: 'evil-cluster-binding',
};

describe('executeDeleteResource', () => {
  test('RoleBinding: get returns 404 -> idempotent no-op, ok:true, delete never called', async () => {
    const readNamespacedRoleBinding = vi.fn().mockRejectedValue(new ApiException(404, 'not found', {}, {}));
    const deleteNamespacedRoleBinding = vi.fn();
    const rbac = fakeRbac({ readNamespacedRoleBinding, deleteNamespacedRoleBinding });

    const result = await executeDeleteResource(rbac, roleBindingAction);

    expect(result).toEqual({ ok: true });
    expect(deleteNamespacedRoleBinding).not.toHaveBeenCalled();
  });

  test('RoleBinding: get fails with a non-404 error -> ok:false, error set, delete never called', async () => {
    const readNamespacedRoleBinding = vi.fn().mockRejectedValue(new ApiException(500, 'internal error', {}, {}));
    const deleteNamespacedRoleBinding = vi.fn();
    const rbac = fakeRbac({ readNamespacedRoleBinding, deleteNamespacedRoleBinding });

    const result = await executeDeleteResource(rbac, roleBindingAction);

    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(deleteNamespacedRoleBinding).not.toHaveBeenCalled();
  });

  test('RoleBinding: get succeeds, delete succeeds -> ok:true', async () => {
    const readNamespacedRoleBinding = vi.fn().mockResolvedValue({});
    const deleteNamespacedRoleBinding = vi.fn().mockResolvedValue({});
    const rbac = fakeRbac({ readNamespacedRoleBinding, deleteNamespacedRoleBinding });

    const result = await executeDeleteResource(rbac, roleBindingAction);

    expect(result).toEqual({ ok: true });
    expect(deleteNamespacedRoleBinding).toHaveBeenCalledWith({ name: 'evil-binding', namespace: 'ns1' });
  });

  test('RoleBinding: get succeeds, delete fails -> ok:false, error message from the caught error', async () => {
    const readNamespacedRoleBinding = vi.fn().mockResolvedValue({});
    const deleteNamespacedRoleBinding = vi.fn().mockRejectedValue(new Error('delete boom'));
    const rbac = fakeRbac({ readNamespacedRoleBinding, deleteNamespacedRoleBinding });

    const result = await executeDeleteResource(rbac, roleBindingAction);

    expect(result).toEqual({ ok: false, error: 'delete boom' });
  });

  test('ClusterRoleBinding variant: get-404 -> ok:true, cluster-scoped calls used (no namespace)', async () => {
    const readClusterRoleBinding = vi.fn().mockRejectedValue(new ApiException(404, 'not found', {}, {}));
    const deleteClusterRoleBinding = vi.fn();
    const rbac = fakeRbac({ readClusterRoleBinding, deleteClusterRoleBinding });

    const result = await executeDeleteResource(rbac, clusterRoleBindingAction);

    expect(result).toEqual({ ok: true });
    expect(readClusterRoleBinding).toHaveBeenCalledWith({ name: 'evil-cluster-binding' });
    expect(deleteClusterRoleBinding).not.toHaveBeenCalled();
  });

  test('ClusterRoleBinding variant: get-ok + delete-ok -> ok:true, cluster-scoped delete called', async () => {
    const readClusterRoleBinding = vi.fn().mockResolvedValue({});
    const deleteClusterRoleBinding = vi.fn().mockResolvedValue({});
    const rbac = fakeRbac({ readClusterRoleBinding, deleteClusterRoleBinding });

    const result = await executeDeleteResource(rbac, clusterRoleBindingAction);

    expect(result).toEqual({ ok: true });
    expect(deleteClusterRoleBinding).toHaveBeenCalledWith({ name: 'evil-cluster-binding' });
  });

  test('never throws even if the rbac client throws a non-Error value', async () => {
    const readNamespacedRoleBinding = vi.fn().mockRejectedValue('a string rejection, not an Error');
    const rbac = fakeRbac({ readNamespacedRoleBinding });

    const result = await executeDeleteResource(rbac, roleBindingAction);

    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
  });
});
