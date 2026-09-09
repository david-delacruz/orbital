import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { Verdict } from '@orbital/core';
import { VerdictDetail } from './VerdictDetail.js';
import * as apiClient from '../api-client.js';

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
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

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

  test('renders a visible error state with a working Back button when the fetch rejects, not an indefinite loading spinner', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockRejectedValue(new Error('network down'));
    const onBack = vi.fn();

    render(<VerdictDetail id="VRD-0142" onBack={onBack} />);

    await waitFor(() => {
      expect(screen.getByText(/unable to load verdict/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Loading VRD-0142/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  test('resets to the error state (not the previous verdict) when navigating to a new id whose fetch fails', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById')
      .mockResolvedValueOnce(fixture)
      .mockResolvedValueOnce(undefined);

    const { rerender } = render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/crash loop detected/)).toBeInTheDocument());

    rerender(<VerdictDetail id="VRD-9999" onBack={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText(/unable to load verdict/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/crash loop detected/)).toBeNull();
  });

  test('renders documented header, timeline, evidence, investigation-trace, and related fields from verdict-detail-fields.md', async () => {
    const withRelated: Verdict = {
      ...fixture,
      relatedVerdicts: [
        {
          id: 'VRD-0141',
          title: 'related earlier finding',
          orbit: 'Identity',
          severity: 'MEDIUM',
          issuedAt: '2026-09-09T13:00:00.000Z',
          relation: 'same user',
        },
      ],
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRelated);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    // Header: confidenceRationale, status, issuedAt, orbitsInvolved.
    expect(screen.getByText(/test rationale/)).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByText(/2026-09-09T14:06:00.000Z/)).toBeInTheDocument();
    expect(screen.getByText(/1 orbit/i)).toBeInTheDocument(); // single distinct orbit (Workloads) in timeline

    // Timeline: evidenceRef link to the evidence item.
    expect(screen.getByRole('link', { name: /E1/ })).toBeInTheDocument();

    // Evidence: rawEventRef "Open raw event" link.
    expect(screen.getByRole('link', { name: /open raw event/i })).toBeInTheDocument();

    // Investigation trace: ordered steps (tier/actor/description).
    expect(screen.getByText(/SLM/)).toBeInTheDocument();
    expect(screen.getByText(/triage/)).toBeInTheDocument();

    // Related: severityDot, id, orbit, timeAgo, plus already-rendered title/relation.
    expect(screen.getByText('related earlier finding')).toBeInTheDocument();
    expect(screen.getByText('same user')).toBeInTheDocument();
    expect(screen.getByText(/VRD-0141/)).toBeInTheDocument();
    expect(screen.getByText(/Identity/)).toBeInTheDocument();
    expect(screen.getByText(/MEDIUM/)).toBeInTheDocument();
    expect(screen.getAllByText(/hr ago|min ago|day/i).length).toBeGreaterThan(0);
  });

  test('shows a clear fallback message instead of the bare "{}" when evidence.rawFields is empty', async () => {
    const withEmptyRawFields: Verdict = {
      ...fixture,
      evidence: [{ id: 'E1', source: 'Kubernetes audit log', timestamp: '2026-09-09T14:02:11.000Z', rawFields: {}, rawEventRef: 'k8s://x' }],
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withEmptyRawFields);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.getByText(/no additional raw fields available/i)).toBeInTheDocument();
    expect(screen.queryByText('{}')).toBeNull();
  });
});
