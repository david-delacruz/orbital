import { describe, test, expect } from 'vitest';
import type { Evidence } from '@orbital/core';
import type { TriageFinding } from '../model-tier/identity-triage-finding-schema.js';
import { generateVerdictId, assembleAndAppendVerdict } from './assemble-verdict.js';
import { fakeAuditStore, scriptedClient } from './test-helpers.js';

function makeTriage(overrides: Partial<TriageFinding> = {}): TriageFinding {
  return {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa', roleName: 'cluster-admin' },
    summary: 'ServiceAccount suspicious-sa is bound to a wildcard-granting role.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
    ...overrides,
  };
}

function makeEvidence(): Evidence[] {
  return [{
    id: 'E1', source: 'Kubernetes RBAC bindings and roles', timestamp: '2026-09-09T12:00:00.000Z',
    rawFields: { pod: { name: 'over-privileged' }, matchedRole: { name: 'cluster-admin' } },
    rawEventRef: 'k8s://orbital-evals/serviceaccounts/suspicious-sa',
  }];
}

describe('generateVerdictId (identity orbit)', () => {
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

describe('assembleAndAppendVerdict (identity orbit)', () => {
  test('builds the verdict header/timeline (orbit: Identity) from triage + the verdictClient narrative, appends it exactly once, and returns it', async () => {
    const triage = makeTriage();
    const evidence = makeEvidence();
    const verdictResponse = {
      whatHappened: 'ServiceAccount suspicious-sa is bound to a wildcard-granting role.', title: 'Excessive permission binding',
      severity: 'HIGH', confidenceRationale: 'RoleBinding grants a rule with verbs: [*].',
      checked: [], recommendation: { action: 'Restrict the role to specific verbs/resources.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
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

    const verdict = await assembleAndAppendVerdict(ctx, triage, '2026-09-09T12:00:00.000Z', evidence, { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa' });

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(verdict.title).toBe('Excessive permission binding');
    expect(verdict.whatHappened).toBe('ServiceAccount suspicious-sa is bound to a wildcard-granting role.');
    expect(verdict.severity).toBe('HIGH');
    expect(verdict.status).toBe('Open');
    expect(verdict.confidence).toBe(0.9);
    expect(verdict.issuedAt).toBe('2026-09-09T12:00:00.000Z');
    expect(verdict.timeline).toEqual([{
      time: '2026-09-09T12:00:00.000Z', orbit: 'Identity', summary: triage.summary,
      detail: triage.summary, evidenceRef: 'E1',
    }]);
    expect(verdict.evidence).toBe(evidence);
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals', serviceAccount: 'suspicious-sa' });
    expect(verdict.id.startsWith('VRD-2026-09-09T12:00:00.000Z-')).toBe(true);
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(store.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'verdict.append' }));
  });
});
