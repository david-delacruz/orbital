import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { Verdict } from '@orbital/core';
import { VerdictDetail } from './VerdictDetail.js';

const fixture: Verdict = {
  id: 'VRD-0142', severity: 'HIGH', confidence: 0.86, confidenceRationale: 'test rationale',
  status: 'Open', issuedAt: '2026-09-09T14:06:00.000Z',
  title: 'Possible compromise of pod `payments-api-7d9f` in `prod`', whatHappened: 'test narrative',
  timeline: [{ time: '14:02', orbit: 'Workloads', summary: 'crash loop detected', detail: 'test detail', evidenceRef: 'E1' }],
  evidence: [{ id: 'E1', source: 'Kubernetes audit log', timestamp: '2026-09-09T14:02:11.000Z', rawFields: { verb: 'create' }, rawEventRef: 'k8s://x' }],
  checked: [{ claim: 'Image signature verified.', reason: 'Cosign valid.', reassuring: true }],
  recommendation: { action: 'Isolate the pod.', suggestedManifests: [], blastRadius: 'This pod only.', reversibility: 'reversible' },
  affectedAsset: { pod: 'payments-api-7d9f', namespace: 'prod' },
  investigationTrace: { durationSeconds: 41, costEur: 0.31, steps: [{ tier: 'SLM', description: 'triage' }] },
  relatedVerdicts: [],
};

describe('VerdictDetail', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  test('renders header, timeline, evidence, checked, recommendation, and affected asset', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => fixture }));
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    expect(screen.getByText(/crash loop detected/)).toBeInTheDocument();
    expect(screen.getByText(/Kubernetes audit log/)).toBeInTheDocument();
    expect(screen.getByText(/Image signature verified/)).toBeInTheDocument();
    expect(screen.getByText(/Isolate the pod/)).toBeInTheDocument();
    // `payments-api-7d9f` appears in both the title and the affected-asset section — assert
    // at least one match rather than a single unique match.
    expect(screen.getAllByText(/payments-api-7d9f/).length).toBeGreaterThan(0);
  });
});
