import { describe, test, expect, vi } from 'vitest';
import { RemediationActionSchema } from '@orbital/core';
import { findOffendingBinding } from './find-offending-binding.js';

describe('findOffendingBinding', () => {
  test('real fixture case: one ClusterRoleBinding matching cluster-admin resolves to a DeleteResource ClusterRoleBinding action', () => {
    const clusterRoleBindings = [{
      name: 'suspicious-sa-cluster-admin',
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];

    const result = findOffendingBinding([], clusterRoleBindings, {
      serviceAccount: 'suspicious-sa',
      namespace: 'orbital-evals',
    });

    expect(result).toEqual({ type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: 'suspicious-sa-cluster-admin' });
    expect(RemediationActionSchema.safeParse(result).success).toBe(true);
  });

  test('synthetic namespaced-RoleBinding case resolves to a DeleteResource RoleBinding action with namespace populated', () => {
    const roleBindings = [{
      name: 'suspicious-role-binding',
      namespace: 'orbital-evals',
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];

    const result = findOffendingBinding(roleBindings, [], {
      serviceAccount: 'suspicious-sa',
      namespace: 'orbital-evals',
    });

    expect(result).toEqual({
      type: 'DeleteResource',
      resourceKind: 'RoleBinding',
      name: 'suspicious-role-binding',
      namespace: 'orbital-evals',
    });
    expect(RemediationActionSchema.safeParse(result).success).toBe(true);
  });

  test('malformed cluster data: sole matching ClusterRoleBinding has undefined name refuses to attach and warns', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const clusterRoleBindings = [{
      name: undefined,
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];

    const result = findOffendingBinding([], clusterRoleBindings, {
      serviceAccount: 'suspicious-sa',
      namespace: 'orbital-evals',
    });

    expect(result).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  test('malformed cluster data: sole matching RoleBinding has undefined namespace refuses to attach and warns', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const roleBindings = [{
      name: 'suspicious-role-binding',
      namespace: undefined,
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];

    const result = findOffendingBinding(roleBindings, [], {
      serviceAccount: 'suspicious-sa',
      namespace: 'orbital-evals',
    });

    expect(result).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  test('zero matches returns undefined', () => {
    const result = findOffendingBinding([], [], {
      serviceAccount: 'suspicious-sa',
      namespace: 'orbital-evals',
    });

    expect(result).toBeUndefined();
  });

  test('two matches (RoleBinding AND ClusterRoleBinding both bind the same serviceAccount to cluster-admin) returns undefined and warns once', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const roleBindings = [{
      name: 'suspicious-role-binding',
      namespace: 'orbital-evals',
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];
    const clusterRoleBindings = [{
      name: 'suspicious-sa-cluster-admin',
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];

    const result = findOffendingBinding(roleBindings, clusterRoleBindings, {
      serviceAccount: 'suspicious-sa',
      namespace: 'orbital-evals',
    });

    expect(result).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  test('subject.serviceAccount undefined returns undefined without inspecting the arrays', () => {
    const roleBindings = [{
      name: 'suspicious-role-binding',
      namespace: 'orbital-evals',
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];
    const clusterRoleBindings = [{
      name: 'suspicious-sa-cluster-admin',
      roleRef: { kind: 'ClusterRole', name: 'cluster-admin' },
      subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }],
    }];

    const result = findOffendingBinding(roleBindings, clusterRoleBindings, {
      serviceAccount: undefined,
      namespace: 'orbital-evals',
    });

    expect(result).toBeUndefined();
  });
});
