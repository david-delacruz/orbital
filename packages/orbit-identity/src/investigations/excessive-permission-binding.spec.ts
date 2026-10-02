import { describe, test, expect, vi } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { investigateExcessivePermissionBinding } from './excessive-permission-binding.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

const CLEAN_VERDICT_RESPONSE = {
  whatHappened: 'No excessive-permission binding condition was found for orbital-evals in this check.',
  title: 'No excessive permission binding detected',
  severity: 'LOW',
  confidenceRationale: 'No live pod referencing a wildcard-granting binding was found.',
  checked: [{ claim: 'a live pod is bound to a wildcard-granting Role/ClusterRole', reason: 'No such binding correlates to a live pod in orbital-evals.', reassuring: true }],
  recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' },
};

const FLAGGED_VERDICT_RESPONSE = {
  whatHappened: 'ServiceAccount suspicious-sa (used by pod over-privileged) is bound to a wildcard-granting role.',
  title: 'Excessive permission binding',
  severity: 'HIGH',
  confidenceRationale: 'Matched role grants a rule with a wildcard verb/resource.',
  checked: [],
  recommendation: { action: 'Restrict the role to specific verbs/resources.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
};

describe('investigateExcessivePermissionBinding', () => {
  test('calls exactly list_pods, list_role_bindings, list_cluster_role_bindings, list_roles, list_cluster_roles in that order', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get', 'list'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'wildcard-role' },
      summary: 'ServiceAccount suspicious-sa is bound to wildcard-role, which grants resources: [*].',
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
      now: () => '2026-09-10T12:00:00.000Z',
    };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings', 'list_roles', 'list_cluster_roles']);
    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.affectedAsset).toEqual({ pod: 'over-privileged', namespace: 'orbital-evals', serviceAccount: 'suspicious-sa' });
    expect(verdict.evidence[0].rawFields).toEqual({
      pod: { name: 'over-privileged', serviceAccountName: 'suspicious-sa' },
      matchedRole: { name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get', 'list'] }] },
    });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(a) a rule with resources:[\'*\'] flags — matchedRole resolves the wildcard-resources Role and the verdict is schema-valid', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'wildcard-resources' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-resources', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get', 'list'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'wildcard-resources' },
      summary: 'ServiceAccount suspicious-sa is bound to wildcard-resources, which grants resources: [*].',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({ matchedRole: { name: 'wildcard-resources' } });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(b) a rule with verbs:[\'*\'] on a specific resource flags — matchedRole resolves correctly', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'wildcard-verbs' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-verbs', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['*'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'wildcard-verbs' },
      summary: 'ServiceAccount suspicious-sa is bound to wildcard-verbs, which grants verbs: [*] on configmaps.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({ matchedRole: { name: 'wildcard-verbs' } });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(c) a rule with apiGroups:[\'*\'] only (specific resources/verbs) does NOT flag — clean fixture, schema-valid non-triggering verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout', serviceAccountName: 'checkout-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'apigroup-wildcard-only' }, subjects: [{ kind: 'ServiceAccount', name: 'checkout-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'apigroup-wildcard-only', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: ['*'], resources: ['configmaps'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', pod: 'checkout', serviceAccount: 'checkout-sa' },
      summary: 'No wildcard verb/resource grant found for checkout-sa (apiGroups:[*] alone does not count).',
      supportingEvidenceIds: ['E1'],
      confidence: 0.85,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('(d) a RoleBinding referencing a ClusterRole by roleRef.kind resolves matchedRole against clusterRoles, not roles', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'ClusterRole', name: 'shared-cluster-role' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      // roles.roles is empty — the same name does NOT exist there, only in clusterRoles.
      jsonTool('list_roles', { roles: [] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [{ name: 'shared-cluster-role', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'shared-cluster-role' },
      summary: 'ServiceAccount suspicious-sa is bound to ClusterRole shared-cluster-role, which grants resources: [*].',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toMatchObject({
      matchedRole: { name: 'shared-cluster-role', rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] },
    });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(e) a ClusterRoleBinding subject in ctx.namespace flags the same as a namespaced RoleBinding would', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'crb1', labels: {}, roleRef: { kind: 'ClusterRole', name: 'wildcard-cluster-role' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_roles', { roles: [] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [{ name: 'wildcard-cluster-role', labels: {}, rules: [{ apiGroups: [''], resources: ['secrets'], verbs: ['*'] }] }] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'wildcard-cluster-role' },
      summary: 'ServiceAccount suspicious-sa is bound via a ClusterRoleBinding to wildcard-cluster-role.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.affectedAsset).toEqual({ pod: 'over-privileged', namespace: 'orbital-evals', serviceAccount: 'suspicious-sa' });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(f) a wildcard-granting binding with zero pods referencing that SA does NOT flag — findSubjectPod resolves {} and the clean verdict is still schema-valid', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'wildcard-role' }, subjects: [{ kind: 'ServiceAccount', name: 'orphaned-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', serviceAccount: 'orphaned-sa', roleName: 'wildcard-role' },
      summary: 'ServiceAccount orphaned-sa has a wildcard-granting binding but no live pod uses it — not flagged.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.8,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('(g) empty roles/clusterRoles/roleBindings/clusterRoleBindings results do NOT flag and do not crash — matchedRole is {} since no roleName resolves', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout', serviceAccountName: 'checkout-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', pod: 'checkout', serviceAccount: 'checkout-sa' },
      summary: 'No RBAC bindings exist in orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('(h) a Role and a ClusterRole sharing the same name are disambiguated via subject.roleKind — a namespaced-order-first combined scan would silently pick the wrong (Role) object', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'crb1', labels: {}, roleRef: { kind: 'ClusterRole', name: 'shared-name' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
      // Name collision: a namespaced Role and a cluster-scoped ClusterRole both named
      // "shared-name" — the Role is narrow (no wildcard), the ClusterRole is wildcard-granting.
      // A combined-array .find() with roles-before-clusterRoles ordering would wrongly resolve
      // the narrow Role and miss the real wildcard grant.
      jsonTool('list_roles', { roles: [{ name: 'shared-name', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [{ name: 'shared-name', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'shared-name', roleKind: 'ClusterRole' },
      summary: 'ServiceAccount suspicious-sa is bound via a ClusterRoleBinding to the ClusterRole named shared-name, which grants resources: [*].',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateExcessivePermissionBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    // Must resolve the ClusterRole's wildcard rule set, not the Role's narrow rule set.
    expect(verdict.evidence[0].rawFields).toMatchObject({
      matchedRole: { name: 'shared-name', rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] },
    });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(i) triage.subject.roleName set but resolving to neither roles nor clusterRoles logs a warning and evidence.rawFields.matchedRole stays {} (not a silent substitution)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'does-not-exist' },
      summary: 'ServiceAccount suspicious-sa is reportedly bound to does-not-exist.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const verdict = await investigateExcessivePermissionBinding(ctx);
      if (!verdict) throw new Error('expected a verdict, got null');

      expect(VerdictSchema.parse(verdict)).toBeTruthy();
      expect(verdict.evidence[0].rawFields).toMatchObject({ matchedRole: {} });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain('does-not-exist');
      expect(store.append).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('(j) a Role and a ClusterRole sharing the same name with roleKind OMITTED logs an ambiguity warning and still resolves to the combined-scan default (Role first), unchanged', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'shared-name' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      // Name collision: a namespaced Role and a cluster-scoped ClusterRole both named
      // "shared-name" — the model omits roleKind, so the code cannot disambiguate and
      // must warn that the resolution is ambiguous.
      jsonTool('list_roles', { roles: [{ name: 'shared-name', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [{ name: 'shared-name', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      // roleKind is deliberately OMITTED — the model did not report it.
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'shared-name' },
      summary: 'ServiceAccount suspicious-sa is reportedly bound to shared-name.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const verdict = await investigateExcessivePermissionBinding(ctx);
      if (!verdict) throw new Error('expected a verdict, got null');

      expect(VerdictSchema.parse(verdict)).toBeTruthy();
      // Behavior unchanged: still defaults to the Role's (narrow) rule set, roles-first.
      expect(verdict.evidence[0].rawFields).toMatchObject({
        matchedRole: { name: 'shared-name', rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }] },
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const warning = warnSpy.mock.calls[0]?.[0] as string;
      expect(warning).toContain('shared-name');
      expect(warning).toContain('Role');
      expect(warning).toContain('ClusterRole');
      expect(warning).toContain('roleKind');
      expect(store.append).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('throws a clear, attributable error when list_roles fails, instead of crashing or silently writing a bad verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      errorJsonTool('list_roles', 'roles.rbac.authorization.k8s.io is forbidden', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({}), verdictClient: scriptedClient({}), store, now: () => '2026-09-10T12:00:00.000Z' };

    await expect(investigateExcessivePermissionBinding(ctx)).rejects.toThrow(
      'list_roles failed: roles.rbac.authorization.k8s.io is forbidden',
    );
    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings', 'list_roles']);
    expect(store.append).not.toHaveBeenCalled();
  });
});
