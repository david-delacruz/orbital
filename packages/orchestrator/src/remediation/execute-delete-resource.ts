import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import { ApiException } from '@kubernetes/client-node';
import type { RemediationAction } from '@orbital/core';

export interface ExecuteDeleteResourceResult {
  ok: boolean;
  error?: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Executes the one narrow, reversible remediation this project supports: deleting the offending
 * RoleBinding/ClusterRoleBinding a service-account-cluster-admin verdict found. Never throws.
 *
 * `get` first: a 404 on `get` means the target is already gone -- treated as an idempotent
 * no-op (`{ok:true}`), not a failure, per the plan's Recommended Defaults. Any other `get` error
 * (network, RBAC-denied, etc.) is real and returned as `{ok:false, error}` without attempting
 * delete. A successful `get` proceeds to `delete`, catching and returning `{ok:false, error}` on
 * failure, `{ok:true}` on success.
 */
export async function executeDeleteResource(
  rbac: RbacAuthorizationV1Api,
  action: RemediationAction,
): Promise<ExecuteDeleteResourceResult> {
  if (action.resourceKind === 'RoleBinding') {
    try {
      await rbac.readNamespacedRoleBinding({ name: action.name, namespace: action.namespace! });
    } catch (err) {
      if (err instanceof ApiException && err.code === 404) return { ok: true };
      return { ok: false, error: errorMessage(err) };
    }
    try {
      await rbac.deleteNamespacedRoleBinding({ name: action.name, namespace: action.namespace! });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  }

  try {
    await rbac.readClusterRoleBinding({ name: action.name });
  } catch (err) {
    if (err instanceof ApiException && err.code === 404) return { ok: true };
    return { ok: false, error: errorMessage(err) };
  }
  try {
    await rbac.deleteClusterRoleBinding({ name: action.name });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
