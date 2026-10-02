import { describe, test, expect } from 'vitest';
import type { Evidence } from '@orbital/core';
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
