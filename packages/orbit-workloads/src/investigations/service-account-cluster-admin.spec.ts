import { describe, test, expect } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import { investigateServiceAccountClusterAdmin } from './service-account-cluster-admin.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

describe('investigateServiceAccountClusterAdmin', () => {
  test('calls exactly list_pods, list_role_bindings, list_cluster_role_bindings in that order, regardless of tool-output content', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa', labels: { 'orbital.dev/incident-id': 'cluster-admin-sa' } }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'suspicious-binding', roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
    ]);
    const triageResponse = { incidentDetected: true, subject: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa', incidentId: 'cluster-admin-sa' }, summary: 'ServiceAccount suspicious-sa is bound to cluster-admin.', supportingEvidenceIds: ['E1'], confidence: 0.93 };
    const verdictResponse = { whatHappened: 'ServiceAccount suspicious-sa is bound to the cluster-admin ClusterRole via suspicious-binding.', title: 'ServiceAccount with cluster-admin', severity: 'CRITICAL', confidenceRationale: 'ClusterRoleBinding roleRef.name is cluster-admin and subjects includes suspicious-sa in orbital-evals.', checked: [], recommendation: { action: 'Remove the cluster-admin binding for suspicious-sa.', suggestedManifests: [], blastRadius: 'cluster-wide.', reversibility: 'reversible' } };

    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateServiceAccountClusterAdmin(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings']);
    expect(verdict.affectedAsset.pod).toBeUndefined();
    expect(verdict.whatHappened).toContain('cluster-admin');
    expect(verdict.evidence[0].rawFields).toMatchObject({ name: 'over-privileged' });
    expect(verdict.evidence[0].rawFields).not.toHaveProperty('pods');
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(verdict.remediationAction).toEqual({
      type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: 'suspicious-binding',
    });
  });

  test('a cluster-wide binding read while investigating ANOTHER namespace is left to the service account\'s own namespace', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'suspicious-binding', roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
    ]);
    // The model finds the binding but names the service account's real namespace, not the one under investigation.
    const triageResponse = { incidentDetected: true, subject: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa' }, summary: 'suspicious-sa is bound to cluster-admin.', supportingEvidenceIds: ['E1'], confidence: 0.9 };
    const store = fakeAuditStore();
    const verdict = await investigateServiceAccountClusterAdmin({
      registry,
      namespace: 'default',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: {} }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    });
    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('clean (non-triggering) fixture: a binding referencing a different namespace does not produce a finding', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout-7d9', serviceAccountName: 'checkout-sa', labels: { 'orbital.dev/incident-id': 'cluster-admin-sa' } }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'other-ns-binding', roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: [{ kind: 'ServiceAccount', name: 'other-sa', namespace: 'kube-system' }] }] }, calls),
    ]);
    const triageResponse = { incidentDetected: false, subject: { namespace: 'orbital-evals', serviceAccount: 'checkout-sa', incidentId: 'cluster-admin-sa' }, summary: 'No orbital-evals ServiceAccount is bound to cluster-admin.', supportingEvidenceIds: ['E1'], confidence: 0.9 };
    const verdictResponse = { whatHappened: 'No cluster-admin ServiceAccount binding condition was found for orbital-evals in this check.', title: 'No cluster-admin ServiceAccount detected', severity: 'LOW', confidenceRationale: 'The only cluster-admin ClusterRoleBinding references a ServiceAccount in kube-system, not orbital-evals.', checked: [{ claim: 'a ServiceAccount used in orbital-evals is bound to cluster-admin', reason: 'The only cluster-admin ClusterRoleBinding subject is in namespace kube-system, not orbital-evals.', reassuring: true }], recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' } };

    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateServiceAccountClusterAdmin(ctx);

    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings']);
    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('resolves subject evidence via the PRIMARY real-name matcher (subject.serviceAccount) when the triage response has no incidentId — the production shape, since a real model never populates subject.incidentId (Fresh Review Resolution, MEDIUM finding 2)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'suspicious-binding', roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
    ]);
    // No subject.incidentId here — the fallback label-match path must never be exercised for
    // this test to prove anything about the primary matcher.
    const triageResponse = { incidentDetected: true, subject: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa' }, summary: 'ServiceAccount suspicious-sa is bound to cluster-admin.', supportingEvidenceIds: ['E1'], confidence: 0.93 };
    const verdictResponse = { whatHappened: 'ServiceAccount suspicious-sa is bound to the cluster-admin ClusterRole via suspicious-binding.', title: 'ServiceAccount with cluster-admin', severity: 'CRITICAL', confidenceRationale: 'ClusterRoleBinding roleRef.name is cluster-admin and subjects includes suspicious-sa in orbital-evals.', checked: [], recommendation: { action: 'Remove the cluster-admin binding for suspicious-sa.', suggestedManifests: [], blastRadius: 'cluster-wide.', reversibility: 'reversible' } };

    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateServiceAccountClusterAdmin(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings']);
    expect(verdict.evidence[0].rawFields).toEqual({ name: 'over-privileged', serviceAccountName: 'suspicious-sa' });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('throws a clear, attributable error when list_cluster_role_bindings fails, instead of crashing inside findSubjectPod or silently writing a bad verdict (Fix 1, REM-FIX)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      errorJsonTool('list_cluster_role_bindings', 'clusterroles.rbac.authorization.k8s.io is forbidden', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({}),
      verdictClient: scriptedClient({}),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    await expect(investigateServiceAccountClusterAdmin(ctx)).rejects.toThrow(
      'list_cluster_role_bindings failed: clusterroles.rbac.authorization.k8s.io is forbidden',
    );
    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings']);
    expect(store.append).not.toHaveBeenCalled();
  });
});
