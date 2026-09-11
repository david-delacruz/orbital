import { describe, test, expect, vi } from 'vitest';
import type { RbacAuthorizationV1Api, V1RoleList } from '@kubernetes/client-node';
import { createListRolesTool } from './list-roles.js';

function fakeRbac(list: V1RoleList): RbacAuthorizationV1Api {
  return { listNamespacedRole: vi.fn().mockResolvedValue(list) } as unknown as RbacAuthorizationV1Api;
}

const SAMPLE_LIST: V1RoleList = {
  items: [
    {
      metadata: { name: 'checkout-role', namespace: 'orbital-evals', labels: { app: 'checkout' } },
      rules: [
        { apiGroups: [''], resources: ['*'], verbs: ['get', 'list'] },
        { apiGroups: [''], resources: ['configmaps'], verbs: ['*'] },
      ],
    },
  ],
} as unknown as V1RoleList;

describe('list_roles tool', () => {
  test('maps a fake V1Role with a wildcard-resources rule and a wildcard-verbs rule, both round-tripping into rules', async () => {
    const tool = createListRolesTool(fakeRbac(SAMPLE_LIST));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.roles).toHaveLength(1);
    expect(parsed.roles[0]).toMatchObject({
      name: 'checkout-role',
      namespace: 'orbital-evals',
      labels: { app: 'checkout' },
      rules: [
        { apiGroups: [''], resources: ['*'], verbs: ['get', 'list'] },
        { apiGroups: [''], resources: ['configmaps'], verbs: ['*'] },
      ],
    });
  });

  test('calls the underlying API with exactly the requested namespace', async () => {
    const rbac = fakeRbac(SAMPLE_LIST);
    const tool = createListRolesTool(rbac);
    await tool.execute({ namespace: 'orbital-evals' });
    expect(rbac.listNamespacedRole).toHaveBeenCalledWith({ namespace: 'orbital-evals' });
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const rbac = {
      listNamespacedRole: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
    } as unknown as RbacAuthorizationV1Api;
    const tool = createListRolesTool(rbac);
    const result = await tool.execute({ namespace: 'x' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_roles' });
    expect(parsed.message).toContain('forbidden');
  });

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const rbac = {
        listNamespacedRole: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
      } as unknown as RbacAuthorizationV1Api;
      const tool = createListRolesTool(rbac);
      await tool.execute({ namespace: 'x' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('list_roles');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('forbidden');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createListRolesTool(fakeRbac(SAMPLE_LIST));
    expect(tool.name).toBe('list_roles');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['namespace'],
    });
  });
});
