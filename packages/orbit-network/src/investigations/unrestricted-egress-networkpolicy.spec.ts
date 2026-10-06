import { describe, test, expect } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { investigateUnrestrictedEgressNetworkPolicy } from './unrestricted-egress-networkpolicy.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

describe('investigateUnrestrictedEgressNetworkPolicy', () => {
  test('P2: flags an incident when there are zero Egress-typed NetworkPolicies (no egress restriction exists at all)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_network_policies', {
        networkPolicies: [{
          name: 'ingress-only', namespace: 'orbital-evals', labels: {},
          policyTypes: ['Ingress'], podSelector: {}, egress: [],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', incidentId: 'unrestricted-egress-networkpolicy' },
      summary: 'No Egress-typed NetworkPolicy restricts egress in this namespace.',
      supportingEvidenceIds: ['E1'], confidence: 0.9,
    };
    const verdictResponse = {
      whatHappened: 'No NetworkPolicy restricts egress traffic in orbital-evals.', title: 'Unrestricted egress: no Egress policy',
      severity: 'HIGH', confidenceRationale: 'No policy in policyTypes includes Egress.',
      checked: [], recommendation: { action: 'Add a restrictive Egress NetworkPolicy.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateUnrestrictedEgressNetworkPolicy(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_network_policies']);
    expect(() => VerdictSchema.parse(verdict)).not.toThrow();
    expect(verdict.whatHappened).toContain('No NetworkPolicy restricts egress');
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals' });
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(store.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'verdict.append' }));
  });

  test('P2: flags an incident when an Egress-typed policy has an empty `to` (matches all destinations)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_network_policies', {
        networkPolicies: [{
          name: 'empty-to-egress', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'unrestricted-egress-networkpolicy' },
          policyTypes: ['Egress'], podSelector: {}, egress: [{ to: [], ports: [] }],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', networkPolicyName: 'empty-to-egress', incidentId: 'unrestricted-egress-networkpolicy' },
      summary: 'Egress rule in empty-to-egress has an empty `to`, matching all destinations.',
      supportingEvidenceIds: ['E1'], confidence: 0.92,
    };
    const verdictResponse = {
      whatHappened: 'NetworkPolicy empty-to-egress permits egress to all destinations via an empty `to`.', title: 'Unrestricted egress: empty `to`',
      severity: 'HIGH', confidenceRationale: 'Egress rule has no `to` peer, matching all destinations.',
      checked: [], recommendation: { action: 'Restrict egress to known peers.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateUnrestrictedEgressNetworkPolicy(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_network_policies']);
    expect(() => VerdictSchema.parse(verdict)).not.toThrow();
    expect(verdict.whatHappened).toContain('empty-to-egress');
    // Evidence is filtered to only the matching (labeled) policy, never the full namespace list.
    expect(verdict.evidence[0]?.rawFields).toEqual({
      networkPolicies: [{
        name: 'empty-to-egress', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'unrestricted-egress-networkpolicy' },
        policyTypes: ['Egress'], podSelector: {}, egress: [{ to: [], ports: [] }],
      }],
    });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('P2: flags an incident when an Egress-typed policy has an ipBlock.cidr of 0.0.0.0/0 (allow-all)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_network_policies', {
        networkPolicies: [{
          name: 'allow-all-cidr', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'unrestricted-egress-networkpolicy' },
          policyTypes: ['Egress'], podSelector: {},
          egress: [{ to: [{ ipBlock: { cidr: '0.0.0.0/0' } }], ports: [] }],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', networkPolicyName: 'allow-all-cidr', incidentId: 'unrestricted-egress-networkpolicy' },
      summary: 'Egress rule in allow-all-cidr permits 0.0.0.0/0, an allow-all CIDR block.',
      supportingEvidenceIds: ['E1'], confidence: 0.95,
    };
    const verdictResponse = {
      whatHappened: 'NetworkPolicy allow-all-cidr permits egress to 0.0.0.0/0.', title: 'Unrestricted egress: allow-all CIDR',
      severity: 'HIGH', confidenceRationale: 'ipBlock.cidr is 0.0.0.0/0, matching every destination.',
      checked: [], recommendation: { action: 'Restrict egress to known peers.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateUnrestrictedEgressNetworkPolicy(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_network_policies']);
    expect(() => VerdictSchema.parse(verdict)).not.toThrow();
    expect(verdict.whatHappened).toContain('0.0.0.0/0');
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('P1: does NOT flag a properly restrictive Egress policy that has a real `to` peer (no 0.0.0.0/0 ipBlock)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_network_policies', {
        networkPolicies: [{
          name: 'restrictive-egress', namespace: 'orbital-evals', labels: {},
          policyTypes: ['Egress'], podSelector: {},
          egress: [{ to: [{ podSelector: { matchLabels: { app: 'checkout-db' } } }], ports: [{ port: 5432, protocol: 'TCP' }] }],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', networkPolicyName: 'restrictive-egress' },
      summary: 'restrictive-egress restricts egress to a specific pod selector peer; no unrestricted egress found.',
      supportingEvidenceIds: [], confidence: 0.9,
    };
    const verdictResponse = {
      whatHappened: 'No unrestricted-egress condition was found for restrictive-egress in this check.', title: 'No unrestricted egress detected',
      severity: 'LOW', confidenceRationale: 'Egress rule has a specific podSelector `to` peer, not an allow-all.',
      checked: [{ claim: 'restrictive-egress permits unrestricted egress', reason: 'egress[0].to has a specific podSelector peer, no 0.0.0.0/0 ipBlock.', reassuring: true }],
      recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateUnrestrictedEgressNetworkPolicy(ctx);

    expect(calls).toEqual(['list_network_policies']);
    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('throws a clear, attributable error when list_network_policies fails, instead of silently writing a bad verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      errorJsonTool('list_network_policies', 'namespaces "orbital-evals" is forbidden: User cannot list resource "networkpolicies"', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({}),
      verdictClient: scriptedClient({}),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    await expect(investigateUnrestrictedEgressNetworkPolicy(ctx)).rejects.toThrow(
      'list_network_policies failed: namespaces "orbital-evals" is forbidden: User cannot list resource "networkpolicies"',
    );
    expect(calls).toEqual(['list_network_policies']);
    expect(store.append).not.toHaveBeenCalled();
  });

  describe('real-run evidence (no eval-harness incident label)', () => {
    async function run(subject: Record<string, unknown>, networkPolicies: unknown[]) {
      const calls: string[] = [];
      const registry = new ToolRegistry([jsonTool('list_network_policies', { networkPolicies }, calls)]);
      const triage = {
        incidentDetected: true, subject: { namespace: 'apps', ...subject },
        summary: 'no egress restriction', supportingEvidenceIds: ['E1'], confidence: 0.9,
      };
      const verdictResponse = {
        whatHappened: 'x', title: 'Unrestricted egress', severity: 'HIGH', confidenceRationale: 'y', checked: [],
        recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'apps', reversibility: 'reversible' },
      };
      const ctx = {
        registry, namespace: 'apps', triageClient: scriptedClient({ triage }), verdictClient: scriptedClient({ verdict: verdictResponse }),
        store: fakeAuditStore(), now: () => '2026-09-09T12:00:00.000Z', investigationKind: 'unrestricted-egress-networkpolicy',
      };
      const verdict = await investigateUnrestrictedEgressNetworkPolicy(ctx);
      if (!verdict) throw new Error('expected a verdict, got null');
      return verdict;
    }

    const policies = [
      { name: 'allow-all-egress', labels: { team: 'x' }, policyTypes: ['Egress'], egress: [{}], podSelector: {} },
      { name: 'ingress-only', policyTypes: ['Ingress'], podSelector: {} },
    ];

    test('records the namespace policies and the true counts instead of an empty list', async () => {
      const v = await run({}, policies);
      const raw = v.evidence[0].rawFields as { networkPolicies: Array<Record<string, unknown>>; totalPoliciesInNamespace: number; egressPoliciesInNamespace: number };
      expect(raw.networkPolicies.map((p) => p.name)).toEqual(['allow-all-egress', 'ingress-only']);
      expect(raw.totalPoliciesInNamespace).toBe(2);
      expect(raw.egressPoliciesInNamespace).toBe(1);
      expect(Object.keys(raw.networkPolicies[0]).sort()).toEqual(['egressRules', 'name', 'policyTypes']);
    });

    test('a finding about one policy records only that policy', async () => {
      const v = await run({ networkPolicyName: 'ingress-only' }, policies);
      const raw = v.evidence[0].rawFields as { networkPolicies: Array<{ name: string }> };
      expect(raw.networkPolicies.map((p) => p.name)).toEqual(['ingress-only']);
    });

    test('zero policies is recorded as a real zero, not as a missing snapshot', async () => {
      const v = await run({}, []);
      const raw = v.evidence[0].rawFields as { totalPoliciesInNamespace: number; egressPoliciesInNamespace: number };
      expect(raw.totalPoliciesInNamespace).toBe(0);
      expect(raw.egressPoliciesInNamespace).toBe(0);
    });
  });
});
