import { describe, test, expect } from 'vitest';
import { computeFingerprint, type Evidence, type FingerprintAsset } from '@orbital/core';
import type { TriageFinding } from '../model-tier/posture-triage-finding-schema.js';
import { generateVerdictId, assembleAndAppendVerdict } from './assemble-verdict.js';
import { fakeAuditStore, scriptedClient } from './test-helpers.js';

function makeTriage(overrides: Partial<TriageFinding> = {}): TriageFinding {
  return {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', serviceAccount: 'orphaned-sa', roleName: 'wildcard-role' },
    summary: 'ServiceAccount orphaned-sa is bound to a wildcard-granting role with no referencing pods.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
    ...overrides,
  };
}

function makeEvidence(): Evidence[] {
  return [{
    id: 'E1', source: 'Kubernetes RBAC bindings and roles', timestamp: '2026-09-11T12:00:00.000Z',
    rawFields: { matchedRole: { name: 'wildcard-role' }, referencingPodCount: 0 },
    rawEventRef: 'k8s://orbital-evals/serviceaccounts/orphaned-sa',
  }];
}

describe('generateVerdictId (posture orbit)', () => {
  test('two ids generated for the SAME timestamp are different (collision-risk fix)', () => {
    const now = '2026-09-11T12:00:00.000Z';
    const id1 = generateVerdictId(now);
    const id2 = generateVerdictId(now);
    expect(id1).not.toBe(id2);
  });

  test('still starts with VRD-<timestamp>- so the ID format is not drastically changed', () => {
    const now = '2026-09-11T12:00:00.000Z';
    expect(generateVerdictId(now)).toMatch(/^VRD-2026-09-11T12:00:00\.000Z-/);
  });
});

describe('assembleAndAppendVerdict (posture orbit)', () => {
  test('builds the verdict header/timeline (orbit: Posture) from triage + the verdictClient narrative, appends it exactly once, and returns it', async () => {
    const triage = makeTriage();
    const evidence = makeEvidence();
    const verdictResponse = {
      whatHappened: 'ServiceAccount orphaned-sa is bound to a wildcard-granting role with no referencing pods.', title: 'Orphaned powerful ServiceAccount',
      severity: 'HIGH', confidenceRationale: 'RoleBinding grants a rule with verbs: [*] and no live pod uses the ServiceAccount.',
      checked: [], recommendation: { action: 'Remove the unused ServiceAccount or restrict the role.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry: undefined as never,
      namespace: 'orbital-evals',
      triageClient: undefined as never,
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-11T12:00:00.000Z',
    };

    const verdict = await assembleAndAppendVerdict(ctx, triage, '2026-09-11T12:00:00.000Z', evidence, { namespace: 'orbital-evals', serviceAccount: 'orphaned-sa' });

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(verdict.title).toBe('Orphaned powerful ServiceAccount');
    expect(verdict.whatHappened).toBe('ServiceAccount orphaned-sa is bound to a wildcard-granting role with no referencing pods.');
    expect(verdict.severity).toBe('HIGH');
    expect(verdict.status).toBe('Open');
    expect(verdict.confidence).toBe(0.9);
    expect(verdict.issuedAt).toBe('2026-09-11T12:00:00.000Z');
    expect(verdict.timeline).toEqual([{
      time: '2026-09-11T12:00:00.000Z', orbit: 'Posture', summary: triage.summary,
      detail: triage.summary, evidenceRef: 'E1',
    }]);
    expect(verdict.evidence).toBe(evidence);
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals', serviceAccount: 'orphaned-sa' });
    expect(verdict.id.startsWith('VRD-2026-09-11T12:00:00.000Z-')).toBe(true);
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(store.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'verdict.append' }));
  });
});

describe('assembleAndAppendVerdict namespace stamping (ADR 0011 D5, Posture orbit)', () => {
  test('affectedAsset.namespace is the namespace the code investigated, not the one the model claimed', async () => {
    const narrative = {
      whatHappened: 'x', title: 't', severity: 'HIGH', confidenceRationale: 'y', checked: [],
      recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry: undefined as never, namespace: 'team-a', triageClient: undefined as never,
      verdictClient: scriptedClient({ verdict: narrative }), store,
      now: () => '2026-09-09T12:00:00.000Z', investigationKind: 'some-kind',
    };
    const claimed = { namespace: 'kube-system', serviceAccount: 'sa-1' };
    const verdict = await assembleAndAppendVerdict(ctx, makeTriage(), '2026-09-09T12:00:00.000Z', makeEvidence(), claimed);
    expect(verdict.affectedAsset.namespace).toBe('team-a');
    expect(verdict.affectedAsset.serviceAccount).toBe('sa-1');
    expect(verdict.fingerprint).toBe(computeFingerprint({
      orbit: 'Posture', kind: 'some-kind', namespace: 'team-a',
      asset: { namespace: 'team-a', serviceAccount: 'sa-1' } as FingerprintAsset,
    }));
    expect(claimed.namespace).toBe('kube-system'); // the caller's object is not mutated
  });

  test('an asset the model gave no namespace for is stamped too', async () => {
    const narrative = {
      whatHappened: 'x', title: 't', severity: 'HIGH', confidenceRationale: 'y', checked: [],
      recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    };
    const ctx = {
      registry: undefined as never, namespace: 'team-b', triageClient: undefined as never,
      verdictClient: scriptedClient({ verdict: narrative }), store: fakeAuditStore(),
      now: () => '2026-09-09T12:00:00.000Z',
    };
    const verdict = await assembleAndAppendVerdict(ctx, makeTriage(), '2026-09-09T12:00:00.000Z', makeEvidence(), {});
    expect(verdict.affectedAsset).toEqual({ namespace: 'team-b' });
  });
});
