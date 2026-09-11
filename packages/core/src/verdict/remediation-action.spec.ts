import { describe, test, expect } from 'vitest';
import { RemediationActionSchema, RemediationResourceKindSchema } from './remediation-action.js';

describe('RemediationActionSchema', () => {
  test('parses a valid ClusterRoleBinding action with no namespace', () => {
    const action = {
      type: 'DeleteResource',
      resourceKind: 'ClusterRoleBinding',
      name: 'default-cluster-admin',
    };
    expect(RemediationActionSchema.parse(action)).toEqual(action);
  });

  test('parses a valid RoleBinding action with a namespace present', () => {
    const action = {
      type: 'DeleteResource',
      resourceKind: 'RoleBinding',
      name: 'grant-admin',
      namespace: 'prod',
    };
    expect(RemediationActionSchema.parse(action)).toEqual(action);
  });

  test('rejects a type other than DeleteResource', () => {
    const action = {
      type: 'PatchResource',
      resourceKind: 'RoleBinding',
      name: 'grant-admin',
      namespace: 'prod',
    };
    expect(() => RemediationActionSchema.parse(action)).toThrow();
  });

  test('rejects a resourceKind outside the enum', () => {
    const action = {
      type: 'DeleteResource',
      resourceKind: 'Role',
      name: 'grant-admin',
      namespace: 'prod',
    };
    expect(() => RemediationActionSchema.parse(action)).toThrow();
  });

  test('RemediationResourceKindSchema has exactly the 2 documented kinds', () => {
    expect(RemediationResourceKindSchema.options).toEqual(['RoleBinding', 'ClusterRoleBinding']);
  });
});
