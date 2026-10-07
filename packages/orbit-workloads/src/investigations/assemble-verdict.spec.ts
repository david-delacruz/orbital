import { describe, test, expect } from 'vitest';
import { computeFingerprint, type Evidence, type FingerprintAsset } from '@orbital/core';
import type { TriageFinding } from '../model-tier/triage-finding-schema.js';
import { generateVerdictId, assembleAndAppendVerdict } from './assemble-verdict.js';
import { fakeAuditStore, scriptedClient } from './test-helpers.js';

function makeTriage(overrides: Partial<TriageFinding> = {}): TriageFinding {
  return {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', pod: 'checkout' },
    summary: 'crash-loop after new image',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
    ...overrides,
  };
}

function makeEvidence(): Evidence[] {
  return [{
    id: 'E1', source: 'Kubernetes pod status', timestamp: '2026-09-09T12:00:00.000Z',
    rawFields: { name: 'checkout-7d9f4c9b8-x2k1p' }, rawEventRef: 'k8s://orbital-evals/pods/checkout',
  }];
}

describe('generateVerdictId', () => {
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

describe('assembleAndAppendVerdict', () => {
  test('builds the verdict header/timeline from triage + the verdictClient narrative, appends it, and returns it', async () => {
    const triage = makeTriage();
    const evidence = makeEvidence();
    const verdictResponse = {
      whatHappened: 'checkout entered CrashLoopBackOff.', title: 'Crash loop after new image',
      severity: 'HIGH', confidenceRationale: 'Deployment annotation confirms the prior image.',
      checked: [], recommendation: { action: 'Roll back.', suggestedManifests: [], blastRadius: 'checkout only.', reversibility: 'reversible' },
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

    const verdict = await assembleAndAppendVerdict(ctx, triage, '2026-09-09T12:00:00.000Z', evidence, { pod: 'checkout', namespace: 'orbital-evals', image: 'checkout:1.3.0' });

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(verdict.title).toBe('Crash loop after new image');
    expect(verdict.whatHappened).toBe('checkout entered CrashLoopBackOff.');
    expect(verdict.severity).toBe('HIGH');
    expect(verdict.status).toBe('Open');
    expect(verdict.confidence).toBe(0.9);
    expect(verdict.issuedAt).toBe('2026-09-09T12:00:00.000Z');
    expect(verdict.timeline).toEqual([{
      time: '2026-09-09T12:00:00.000Z', orbit: 'Workloads', summary: 'crash-loop after new image',
      detail: 'crash-loop after new image', evidenceRef: 'E1',
    }]);
    expect(verdict.evidence).toBe(evidence);
    expect(verdict.affectedAsset).toEqual({ pod: 'checkout', namespace: 'orbital-evals', image: 'checkout:1.3.0' });
    expect(verdict.id.startsWith('VRD-2026-09-09T12:00:00.000Z-')).toBe(true);
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(store.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'verdict.append' }));
  });
});

describe('assembleAndAppendVerdict fingerprint', () => {
  async function build(title: string, pod: string, kind = 'crash-loop-new-image') {
    const narrative = {
      whatHappened: 'x', title, severity: 'HIGH', confidenceRationale: 'y', checked: [],
      recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    };
    const ctx = {
      registry: undefined as never, namespace: 'apps', triageClient: undefined as never,
      verdictClient: scriptedClient({ verdict: narrative }), store: fakeAuditStore(),
      now: () => '2026-09-09T12:00:00.000Z', investigationKind: kind,
    };
    return assembleAndAppendVerdict(ctx, makeTriage(), '2026-09-09T12:00:00.000Z', makeEvidence(), { pod, namespace: 'apps' });
  }

  test('the same issue gets the same fingerprint however the model words the title or whichever replica it saw', async () => {
    const a = await build('Persistent readiness failure', 'finance-web-5b88874bd-5gv5x');
    const b = await build('Recurring probe timeouts', 'finance-web-7c9d6f5b4-abcde');
    expect(a.fingerprint).toMatch(/^fp-[0-9a-f]{12}$/);
    expect(a.fingerprint).toBe(b.fingerprint);
  });

  test('a different workload or a different investigation gets a different fingerprint', async () => {
    const base = await build('t', 'finance-web-5b88874bd-5gv5x');
    expect((await build('t', 'pulse-api-5b88874bd-5gv5x')).fingerprint).not.toBe(base.fingerprint);
    expect((await build('t', 'finance-web-5b88874bd-5gv5x', 'privileged-pod-appeared')).fingerprint).not.toBe(base.fingerprint);
  });
});

describe('assembleAndAppendVerdict namespace stamping (ADR 0011 D5, Workloads orbit)', () => {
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
      orbit: 'Workloads', kind: 'some-kind', namespace: 'team-a',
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
