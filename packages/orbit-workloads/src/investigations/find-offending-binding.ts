import { RemediationActionSchema, type RemediationAction } from '@orbital/core';

export interface BindingSubject { kind?: string; name?: string; namespace?: string; }
export interface RoleBindingSummary { name?: string; namespace?: string; roleRef: { kind?: string; name?: string }; subjects: BindingSubject[]; }
export interface ClusterRoleBindingSummary { name?: string; roleRef: { kind?: string; name?: string }; subjects: BindingSubject[]; }

const CLUSTER_ADMIN_ROLE_NAME = 'cluster-admin';

function matchesSubject(subjects: BindingSubject[], serviceAccount: string, namespace: string): boolean {
  return subjects.some((s) => s.kind === 'ServiceAccount' && s.name === serviceAccount && s.namespace === namespace);
}

/**
 * Mirrors find-subject-pod.ts's established pattern (deterministic code re-derives an object's
 * identity from raw tool data using LLM-reported IDENTITY fields — namespace/serviceAccount —
 * never the object's own name, which the model never reliably knows). UNLIKE
 * findSubjectPod()'s fail-SAFE first-match-wins convention (acceptable for read-only evidence
 * display), this is fail-CLOSED: 0 or 2+ matches -> undefined, no RemediationAction ever
 * attached. Guessing between two candidate write targets is worse than offering no "Apply" at
 * all for that verdict.
 */
export function findOffendingBinding(
  roleBindings: RoleBindingSummary[],
  clusterRoleBindings: ClusterRoleBindingSummary[],
  subject: { serviceAccount?: string; namespace: string },
): RemediationAction | undefined {
  if (!subject.serviceAccount) return undefined;
  const sa = subject.serviceAccount;
  const matchingClusterRoleBindings = clusterRoleBindings.filter(
    (crb) => crb.roleRef.name === CLUSTER_ADMIN_ROLE_NAME && matchesSubject(crb.subjects, sa, subject.namespace),
  );
  const matchingRoleBindings = roleBindings.filter(
    (rb) => rb.roleRef.name === CLUSTER_ADMIN_ROLE_NAME && matchesSubject(rb.subjects, sa, subject.namespace),
  );
  const total = matchingClusterRoleBindings.length + matchingRoleBindings.length;
  if (total !== 1) {
    if (total > 1) {
      console.warn(
        `[findOffendingBinding] ${total} bindings match serviceAccount "${sa}" in namespace ` +
        `"${subject.namespace}" -- refusing to auto-select a remediation target.`,
      );
    }
    return undefined;
  }
  const candidate = matchingClusterRoleBindings[0]
    ? { type: 'DeleteResource' as const, resourceKind: 'ClusterRoleBinding' as const, name: matchingClusterRoleBindings[0].name }
    : { type: 'DeleteResource' as const, resourceKind: 'RoleBinding' as const, name: matchingRoleBindings[0]!.name, namespace: matchingRoleBindings[0]!.namespace };

  const parsed = RemediationActionSchema.safeParse(candidate);
  if (!parsed.success) {
    console.warn(
      '[findOffendingBinding] resolved binding failed RemediationActionSchema validation ' +
      '(malformed name/namespace in cluster data) -- refusing to attach.',
    );
    return undefined;
  }
  return parsed.data;
}
