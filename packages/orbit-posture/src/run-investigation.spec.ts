import { describe, test, expect } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { runPostureInvestigation } from './run-investigation.js';
import { fakeAuditStore, jsonTool, scriptedClient } from './investigations/test-helpers.js';

/**
 * Exit-criteria proof (Phase 2): runPostureInvestigation('orphaned-powerful-serviceaccount', ctx)
 * and runPostureInvestigation('missing-default-deny-networkpolicy', ctx) each produce a
 * schema-valid Verdict (validated by VerdictSchema.parse) against fake tool/LLM responses,
 * and call appendVerdict() exactly once — proving the real DISPATCH wiring, not just the
 * underlying investigate* functions in isolation.
 */
describe('runPostureInvestigation', () => {
  test('orphaned-powerful-serviceaccount dispatches to investigateOrphanedPowerfulServiceAccount and produces a schema-valid Verdict, appending it exactly once', async () => {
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
      summary: 'ServiceAccount orphaned-sa is bound to wildcard-role with no referencing pods.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const verdictResponse = {
      whatHappened: 'ServiceAccount orphaned-sa is bound to a wildcard-granting role with no referencing pods.',
      title: 'Orphaned powerful ServiceAccount', severity: 'HIGH', confidenceRationale: 'Matched role grants resources: [*] and zero pods reference it.',
      checked: [], recommendation: { action: 'Remove the unused ServiceAccount.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-11T12:00:00.000Z',
    };

    const verdict = await runPostureInvestigation('orphaned-powerful-serviceaccount', ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('missing-default-deny-networkpolicy dispatches to investigateMissingDefaultDenyNetworkPolicy and produces a schema-valid Verdict, appending it exactly once', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_network_policies', { networkPolicies: [] }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals' },
      summary: 'No NetworkPolicy objects exist in orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.85,
    };
    const verdictResponse = {
      whatHappened: 'No NetworkPolicy objects exist in orbital-evals.',
      title: 'Missing default-deny NetworkPolicy', severity: 'MEDIUM', confidenceRationale: 'list_network_policies returned zero objects.',
      checked: [], recommendation: { action: 'Add a default-deny NetworkPolicy.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-11T12:00:00.000Z',
    };

    const verdict = await runPostureInvestigation('missing-default-deny-networkpolicy', ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(store.append).toHaveBeenCalledTimes(1);
  });
});
