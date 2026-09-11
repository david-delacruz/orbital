import { describe, test, expect, vi } from 'vitest';
import type { RbacAuthorizationV1Api, V1RoleBindingList } from '@kubernetes/client-node';
import { createListRoleBindingsTool } from './list-role-bindings.js';

function fakeRbac(list: V1RoleBindingList): RbacAuthorizationV1Api {
  return { listNamespacedRoleBinding: vi.fn().mockResolvedValue(list) } as unknown as RbacAuthorizationV1Api;
}

const SAMPLE_LIST: V1RoleBindingList = {
  items: [
    {
      metadata: { name: 'checkout-binding', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'inc-1' } },
      roleRef: { kind: 'Role', name: 'checkout-role', apiGroup: 'rbac.authorization.k8s.io' },
      subjects: [{ kind: 'ServiceAccount', name: 'checkout-sa', namespace: 'orbital-evals' }],
    },
  ],
} as unknown as V1RoleBindingList;

describe('list_role_bindings tool', () => {
  test('returns a JSON summary of roleRef and subjects', async () => {
    const tool = createListRoleBindingsTool(fakeRbac(SAMPLE_LIST));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.roleBindings).toHaveLength(1);
    expect(parsed.roleBindings[0]).toMatchObject({
      name: 'checkout-binding',
      namespace: 'orbital-evals',
      roleRef: { kind: 'Role', name: 'checkout-role' },
      subjects: [{ kind: 'ServiceAccount', name: 'checkout-sa', namespace: 'orbital-evals' }],
    });
  });

  test('round-trips metadata.labels into the mapped output (needed for incident-id evidence matching, unlike orbit-workloads’ equivalent)', async () => {
    const tool = createListRoleBindingsTool(fakeRbac(SAMPLE_LIST));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.roleBindings[0].labels).toEqual({ 'orbital.dev/incident-id': 'inc-1' });
  });

  test('calls the underlying API with exactly the requested namespace', async () => {
    const rbac = fakeRbac(SAMPLE_LIST);
    const tool = createListRoleBindingsTool(rbac);
    await tool.execute({ namespace: 'orbital-evals' });
    expect(rbac.listNamespacedRoleBinding).toHaveBeenCalledWith({ namespace: 'orbital-evals' });
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const rbac = {
      listNamespacedRoleBinding: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
    } as unknown as RbacAuthorizationV1Api;
    const tool = createListRoleBindingsTool(rbac);
    const result = await tool.execute({ namespace: 'x' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_role_bindings' });
    expect(parsed.message).toContain('forbidden');
  });

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const rbac = {
        listNamespacedRoleBinding: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
      } as unknown as RbacAuthorizationV1Api;
      const tool = createListRoleBindingsTool(rbac);
      await tool.execute({ namespace: 'x' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('list_role_bindings');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('forbidden');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createListRoleBindingsTool(fakeRbac(SAMPLE_LIST));
    expect(tool.name).toBe('list_role_bindings');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['namespace'],
    });
  });
});
