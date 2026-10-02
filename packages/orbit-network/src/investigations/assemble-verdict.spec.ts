import { describe, test, expect } from 'vitest';
import type { Evidence } from '@orbital/core';
import type { TriageFinding } from '../model-tier/network-triage-finding-schema.js';
import { generateVerdictId, assembleAndAppendVerdict } from './assemble-verdict.js';
import { fakeAuditStore, scriptedClient } from './test-helpers.js';

function makeTriage(overrides: Partial<TriageFinding> = {}): TriageFinding {
  return {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', networkPolicyName: 'allow-all-egress' },
    summary: 'unrestricted egress',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
    ...overrides,
  };
}

function makeEvidence(): Evidence[] {
  return [{
    id: 'E1', source: 'Kubernetes NetworkPolicy list', timestamp: '2026-09-09T12:00:00.000Z',
    rawFields: { networkPolicies: [{ name: 'allow-all-egress' }] },
    rawEventRef: 'k8s://orbital-evals/networkpolicies/allow-all-egress',
  }];
}

describe('generateVerdictId (network orbit)', () => {
  test('two ids generated for the SAME timestamp are different (collision-risk fix)', () => {
    const now = '2026-09-09T12:00:00.000Z';
    const id1 = generateVerdictId(now);
    const id2 = generateVerdictId(now);
    expect(id1).not.toBe(id2);
  });

  test('still starts with VRD-<timestamp>- so the ID format is not drastically changed', () => {
    const now = '2026-09-09T12:00:00.000Z';
    expect(generateVerdictId(now)).toMatch(/^VRD-2026-09-09T12:00:00\.000Z-/);
  });
});

describe('assembleAndAppendVerdict (network orbit)', () => {
  test('builds the verdict header/timeline (orbit: Network) from triage + the verdictClient narrative, appends it, and returns it', async () => {
    const triage = makeTriage();
    const evidence = makeEvidence();
    const verdictResponse = {
      whatHappened: 'NetworkPolicy allow-all-egress permits unrestricted egress.', title: 'Unrestricted egress NetworkPolicy',
      severity: 'HIGH', confidenceRationale: 'Egress rule has no restrictive `to` peer.',
      checked: [], recommendation: { action: 'Restrict egress to known peers.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry: undefined as never,
      namespace: 'orbital-evals',
      triageClient: undefined as never,
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await assembleAndAppendVerdict(ctx, triage, '2026-09-09T12:00:00.000Z', evidence, { namespace: 'orbital-evals' });

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(verdict.title).toBe('Unrestricted egress NetworkPolicy');
    expect(verdict.whatHappened).toBe('NetworkPolicy allow-all-egress permits unrestricted egress.');
    expect(verdict.severity).toBe('HIGH');
    expect(verdict.status).toBe('Open');
    expect(verdict.confidence).toBe(0.9);
    expect(verdict.issuedAt).toBe('2026-09-09T12:00:00.000Z');
    expect(verdict.timeline).toEqual([{
      time: '2026-09-09T12:00:00.000Z', orbit: 'Network', summary: 'unrestricted egress',
      detail: 'unrestricted egress', evidenceRef: 'E1',
    }]);
    expect(verdict.evidence).toBe(evidence);
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals' });
    expect(verdict.id.startsWith('VRD-2026-09-09T12:00:00.000Z-')).toBe(true);
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(store.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'verdict.append' }));
  });
});
