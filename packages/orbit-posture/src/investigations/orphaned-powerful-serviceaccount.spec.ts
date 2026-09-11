import { describe, test, expect } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { investigateOrphanedPowerfulServiceAccount } from './orphaned-powerful-serviceaccount.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

const CLEAN_VERDICT_RESPONSE = {
  whatHappened: 'No orphaned-powerful-serviceaccount condition was found for orbital-evals in this check.',
  title: 'No orphaned powerful ServiceAccount detected',
  severity: 'LOW',
  confidenceRationale: 'No wildcard-granting binding with zero referencing pods was found.',
  checked: [{ claim: 'a wildcard-granting binding has zero referencing pods', reason: 'Every wildcard-granting binding correlates to at least one live pod in orbital-evals.', reassuring: true }],
  recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' },
};

const FLAGGED_VERDICT_RESPONSE = {
  whatHappened: 'ServiceAccount orphaned-sa is bound to a wildcard-granting role with no referencing pods.',
  title: 'Orphaned powerful ServiceAccount',
  severity: 'HIGH',
  confidenceRationale: 'Matched role grants a rule with a wildcard verb/resource, and zero pods reference the ServiceAccount.',
  checked: [],
  recommendation: { action: 'Remove the unused ServiceAccount or restrict the role.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
};

describe('investigateOrphanedPowerfulServiceAccount', () => {
  test('calls exactly list_pods, list_role_bindings, list_roles, list_cluster_roles in that order', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'wildcard-role' }, subjects: [{ kind: 'ServiceAccount', name: 'orphaned-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get', 'list'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', serviceAccount: 'orphaned-sa', roleName: 'wildcard-role' },
      summary: 'ServiceAccount orphaned-sa is bound to wildcard-role, which grants resources: [*], with no referencing pods.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }),
      store,
      now: () => '2026-09-11T12:00:00.000Z',
    };

    const verdict = await investigateOrphanedPowerfulServiceAccount(ctx);

    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_roles', 'list_cluster_roles']);
    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals', serviceAccount: 'orphaned-sa' });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(a) a wildcard-granting namespaced RoleBinding with ZERO referencing pods flags — referencingPodCount is 0 and the flagged verdict is schema-valid', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'wildcard-role' }, subjects: [{ kind: 'ServiceAccount', name: 'orphaned-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', serviceAccount: 'orphaned-sa', roleName: 'wildcard-role' },
      summary: 'ServiceAccount orphaned-sa is bound to wildcard-role, which grants resources: [*], with no referencing pods.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateOrphanedPowerfulServiceAccount(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toEqual({
      matchedRole: { name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] },
      referencingPodCount: 0,
    });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(b) same wildcard-granting RoleBinding but with ONE referencing pod does NOT flag (Identity orbit\'s own scope) — referencingPodCount is 1 and the clean verdict is schema-valid', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout', serviceAccountName: 'orphaned-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'wildcard-role' }, subjects: [{ kind: 'ServiceAccount', name: 'orphaned-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', serviceAccount: 'orphaned-sa', roleName: 'wildcard-role' },
      summary: 'ServiceAccount orphaned-sa has a wildcard-granting binding but is referenced by a live pod — not this investigation\'s scope.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.85,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateOrphanedPowerfulServiceAccount(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({ referencingPodCount: 1 });
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(c) a RoleBinding referencing a ClusterRole by roleRef.kind resolves matchedRole against clusterRoles, not roles', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'ClusterRole', name: 'shared-cluster-role' }, subjects: [{ kind: 'ServiceAccount', name: 'orphaned-sa', namespace: 'orbital-evals' }] }] }, calls),
      // roles.roles is empty — the same name does NOT exist there, only in clusterRoles.
      jsonTool('list_roles', { roles: [] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [{ name: 'shared-cluster-role', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', serviceAccount: 'orphaned-sa', roleName: 'shared-cluster-role', roleKind: 'ClusterRole' },
      summary: 'ServiceAccount orphaned-sa is bound to ClusterRole shared-cluster-role, which grants resources: [*], with no referencing pods.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateOrphanedPowerfulServiceAccount(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({
      matchedRole: { name: 'shared-cluster-role', rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] },
      referencingPodCount: 0,
    });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(d) a non-wildcard RoleBinding with zero referencing pods does NOT flag — clean fixture, schema-valid non-triggering verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'narrow-role' }, subjects: [{ kind: 'ServiceAccount', name: 'unused-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'narrow-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', serviceAccount: 'unused-sa', roleName: 'narrow-role' },
      summary: 'ServiceAccount unused-sa has no referencing pods but narrow-role does not grant a wildcard verb/resource.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.85,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateOrphanedPowerfulServiceAccount(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({ referencingPodCount: 0 });
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(e) empty roles/clusterRoles/roleBindings results do NOT flag and do not crash — matchedRole is {} since no roleName resolves', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals' },
      summary: 'No RBAC bindings exist in orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateOrphanedPowerfulServiceAccount(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({ matchedRole: {}, referencingPodCount: 0 });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(f) triage subject omits serviceAccount (e.g. incidentDetected: false) — pods using the implicit default ServiceAccount (serviceAccountName undefined) must NOT be miscounted via undefined === undefined; referencingPodCount is 0', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      // Two pods using the implicit default ServiceAccount (no serviceAccountName field at all).
      jsonTool('list_pods', { pods: [{ name: 'a' }, { name: 'b', serviceAccountName: undefined }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals' },
      summary: 'No RBAC bindings exist in orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateOrphanedPowerfulServiceAccount(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({ referencingPodCount: 0 });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('throws a clear, attributable error when list_roles fails, instead of crashing or silently writing a bad verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      errorJsonTool('list_roles', 'roles.rbac.authorization.k8s.io is forbidden', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({}), verdictClient: scriptedClient({}), store, now: () => '2026-09-11T12:00:00.000Z' };

    await expect(investigateOrphanedPowerfulServiceAccount(ctx)).rejects.toThrow(
      'list_roles failed: roles.rbac.authorization.k8s.io is forbidden',
    );
    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_roles']);
    expect(store.append).not.toHaveBeenCalled();
  });
});
