import { describe, test, expect } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { runIdentityInvestigation } from './run-investigation.js';
import { fakeAuditStore, jsonTool, scriptedClient } from './investigations/test-helpers.js';

/**
 * Exit-criteria proof (Phase 2): runIdentityInvestigation('excessive-permission-binding', ctx)
 * and runIdentityInvestigation('cross-namespace-role-binding', ctx) each produce a
 * schema-valid Verdict (validated by VerdictSchema.parse) against fake tool/LLM responses,
 * and call appendVerdict() exactly once — proving the real DISPATCH wiring, not just the
 * underlying investigate* functions in isolation.
 */
describe('runIdentityInvestigation', () => {
  test('excessive-permission-binding dispatches to investigateExcessivePermissionBinding and produces a schema-valid Verdict, appending it exactly once', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [] }, calls),
      jsonTool('list_roles', { roles: [{ name: 'wildcard-role', namespace: 'orbital-evals', labels: {}, rules: [{ apiGroups: [''], resources: ['*'], verbs: ['get'] }] }] }, calls),
      jsonTool('list_cluster_roles', { clusterRoles: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', pod: 'over-privileged', serviceAccount: 'suspicious-sa', roleName: 'wildcard-role' },
      summary: 'ServiceAccount suspicious-sa is bound to wildcard-role.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const verdictResponse = {
      whatHappened: 'ServiceAccount suspicious-sa is bound to a wildcard-granting role.',
      title: 'Excessive permission binding', severity: 'HIGH', confidenceRationale: 'Matched role grants resources: [*].',
      checked: [], recommendation: { action: 'Restrict the role.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-10T12:00:00.000Z',
    };

    const verdict = await runIdentityInvestigation('excessive-permission-binding', ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('cross-namespace-role-binding dispatches to investigateCrossNamespaceRoleBinding and produces a schema-valid Verdict, appending it exactly once', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'viewer' }, subjects: [{ kind: 'ServiceAccount', name: 'sa1', namespace: 'kube-system' }] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'kube-system', roleBindingName: 'rb1' },
      summary: 'RoleBinding rb1 has a cross-namespace ServiceAccount subject.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.88,
    };
    const verdictResponse = {
      whatHappened: 'RoleBinding rb1 references a ServiceAccount subject in a different namespace.',
      title: 'Cross-namespace RoleBinding subject', severity: 'MEDIUM', confidenceRationale: 'Subject namespace differs from ctx.namespace.',
      checked: [], recommendation: { action: 'Verify the cross-namespace subject is intentional.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-10T12:00:00.000Z',
    };

    const verdict = await runIdentityInvestigation('cross-namespace-role-binding', ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(store.append).toHaveBeenCalledTimes(1);
  });
});
