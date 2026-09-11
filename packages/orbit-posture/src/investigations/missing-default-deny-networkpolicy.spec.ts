import { describe, test, expect } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { investigateMissingDefaultDenyNetworkPolicy } from './missing-default-deny-networkpolicy.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

const CLEAN_VERDICT_RESPONSE = {
  whatHappened: 'No missing-default-deny-networkpolicy condition was found for orbital-evals in this check.',
  title: 'No missing default-deny NetworkPolicy detected',
  severity: 'LOW',
  confidenceRationale: 'At least one NetworkPolicy object exists in orbital-evals.',
  checked: [{ claim: 'orbital-evals has zero NetworkPolicy objects', reason: 'At least one NetworkPolicy object was found in orbital-evals.', reassuring: true }],
  recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' },
};

const FLAGGED_VERDICT_RESPONSE = {
  whatHappened: 'No NetworkPolicy objects exist in orbital-evals — traffic is unrestricted by default.',
  title: 'Missing default-deny NetworkPolicy',
  severity: 'MEDIUM',
  confidenceRationale: 'list_network_policies returned zero objects for orbital-evals.',
  checked: [],
  recommendation: { action: 'Add a default-deny NetworkPolicy to orbital-evals.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
};

describe('investigateMissingDefaultDenyNetworkPolicy', () => {
  test('calls exactly list_network_policies', async () => {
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
    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }),
      store,
      now: () => '2026-09-11T12:00:00.000Z',
    };

    const verdict = await investigateMissingDefaultDenyNetworkPolicy(ctx);

    expect(calls).toEqual(['list_network_policies']);
    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals' });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(a) networkPolicies: [] flags — evidence.rawFields.networkPolicies is [] and the flagged verdict is schema-valid', async () => {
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
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateMissingDefaultDenyNetworkPolicy(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toEqual({ networkPolicies: [] });
    expect(verdict.evidence[0].rawEventRef).toBe('k8s://orbital-evals/networkpolicies');
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(b) networkPolicies containing at least one entry does NOT flag — clean fixture, schema-valid non-triggering verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_network_policies', {
        networkPolicies: [{ name: 'allow-egress', namespace: 'orbital-evals', labels: {}, policyTypes: ['Egress'], podSelector: {}, egress: [] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals' },
      summary: 'At least one NetworkPolicy object exists in orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.85,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-11T12:00:00.000Z' };

    const verdict = await investigateMissingDefaultDenyNetworkPolicy(ctx);

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.evidence[0].rawFields).toEqual({ networkPolicies: [] });
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('throws a clear, attributable error when list_network_policies fails, instead of crashing or silently writing a bad verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      errorJsonTool('list_network_policies', 'networkpolicies.networking.k8s.io is forbidden', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({}), verdictClient: scriptedClient({}), store, now: () => '2026-09-11T12:00:00.000Z' };

    await expect(investigateMissingDefaultDenyNetworkPolicy(ctx)).rejects.toThrow(
      'list_network_policies failed: networkpolicies.networking.k8s.io is forbidden',
    );
    expect(calls).toEqual(['list_network_policies']);
    expect(store.append).not.toHaveBeenCalled();
  });
});
