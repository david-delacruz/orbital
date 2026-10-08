import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react';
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

class MockEventSource {
  static instances: MockEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = MockEventSource.CONNECTING;
  listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(public url: string) {
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: (event: { data: string }) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(cb);
    this.listeners.set(type, existing);
  }

  close(): void {
    this.readyState = MockEventSource.CLOSED;
  }

  emit(type: string, payload?: unknown): void {
    for (const cb of this.listeners.get(type) ?? []) {
      cb({ data: JSON.stringify(payload) });
    }
  }
}

describe('VerdictDetail', () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    // Remediation is opt-in (ADR 0010); the Apply-flow tests below run against an install that
    // opted in. The disabled cases override this per test.
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ remediation: { enabled: true } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('renders header, timeline, evidence, checked, recommendation, and affected asset', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => fixture }));
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    expect(screen.getByText(/crash loop detected/)).toBeInTheDocument();
    // "Kubernetes audit log" legitimately appears twice by design -- once in the timeline's
    // "evidence E1 · {source}" link and once in the evidence card's own header.
    expect(screen.getAllByText(/Kubernetes audit log/).length).toBeGreaterThan(0);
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

    // Header: confidenceRationale, status, issuedAt (short clock form derived from the UTC
    // instant, design copy is "issued 14:06 · 6 min ago · N findings correlated"), orbit badge.
    expect(screen.getByText(/test rationale/)).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByText(/issued 14:06/)).toBeInTheDocument();
    expect(screen.getByText(/Workloads orbit/i)).toBeInTheDocument(); // single distinct orbit (Workloads) in timeline
    // fixture's one timeline entry has an evidenceRef, so it counts as 1 correlated finding.
    expect(screen.getByText(/1 finding correlated/i)).toBeInTheDocument();

    // Timeline: evidenceRef link to the evidence item.
    expect(screen.getByRole('link', { name: /E1/ })).toBeInTheDocument();

    // Evidence: rawEventRef "Open raw event" link.
    expect(screen.getByRole('link', { name: /open raw event/i })).toBeInTheDocument();

    // Investigation trace: ordered steps (tier/actor/description).
    const trace = screen.getByRole('region', { name: 'investigation-trace' });
    expect(within(trace).getByText(/SLM/)).toBeInTheDocument();
    expect(within(trace).getByText(/triage/)).toBeInTheDocument();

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

  // ---------------------------------------------------------------------------
  // REM-FIX HIGH (post-close holistic recheck, finding 3): VerdictDetail fetched once on
  // mount and never subscribed to live updates, unlike OrbitalView -- a user who opens a
  // verdict and leaves it open never saw it update (status transitions, new evidence).
  // ---------------------------------------------------------------------------

  test('updates in place when a live SSE verdict event arrives for the currently-displayed id', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText('Open')).toBeInTheDocument());

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    const resolved: Verdict = { ...fixture, status: 'Resolved' };
    act(() => {
      source.emit('verdict', resolved);
    });

    await waitFor(() => expect(screen.getByText('Resolved')).toBeInTheDocument());
    expect(screen.queryByText('Open')).toBeNull();
  });

  test('ignores a live SSE verdict event for a different id than the one currently displayed', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText('Open')).toBeInTheDocument());

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    const otherVerdict: Verdict = { ...fixture, id: 'VRD-9999', status: 'Resolved' };
    act(() => {
      source.emit('verdict', otherVerdict);
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('Open')).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX HIGH (recheck of 44fcdb5's own SSE-subscription fix): the initial fetch and the
  // SSE subscription are started in the same effect with no ordering guard between them -- if
  // a 'verdict' SSE event for the currently-viewed id arrives BEFORE the initial
  // fetchVerdictById() promise resolves, the fetch's `.then` must not stomp the fresher
  // SSE-delivered state when it resolves afterward.
  // ---------------------------------------------------------------------------

  test('does not let a slower-resolving initial fetch overwrite a verdict already delivered via SSE', async () => {
    let resolveFetch!: (v: Verdict) => void;
    const deferredFetch = new Promise<Verdict>((resolve) => {
      resolveFetch = resolve;
    });
    vi.spyOn(apiClient, 'fetchVerdictById').mockReturnValue(deferredFetch);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    const resolved: Verdict = { ...fixture, status: 'Resolved' };
    act(() => {
      source.emit('verdict', resolved);
    });
    await waitFor(() => expect(screen.getByText('Resolved')).toBeInTheDocument());

    // The initial fetch, started before the SSE event arrived, now resolves with stale data.
    await act(async () => {
      resolveFetch(fixture); // fixture.status === 'Open'
      await deferredFetch;
    });

    expect(screen.getByText('Resolved')).toBeInTheDocument();
    expect(screen.queryByText('Open')).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX (deferred item): Evidence.rawEventRef is an unconstrained z.string() in
  // packages/core/src/verdict/evidence.ts -- rendering it as an unvalidated <a href> is an
  // XSS/open-redirect risk (e.g. a "javascript:" URI). Only render as a clickable link when the
  // scheme matches an explicit allowlist (http(s) or k8s); otherwise render as plain text.
  // ---------------------------------------------------------------------------

  test('renders evidence.rawEventRef as a clickable link when its scheme is in the allowlist (https/k8s)', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture); // fixture uses 'k8s://x'

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    const link = screen.getByRole('link', { name: /open raw event/i });
    expect(link).toHaveAttribute('href', 'k8s://x');
  });

  test('renders evidence.rawEventRef as plain, non-clickable text when its scheme is not in the allowlist', async () => {
    const withUnsafeRef: Verdict = {
      ...fixture,
      evidence: [{
        id: 'E1', source: 'Kubernetes audit log', timestamp: '2026-09-09T14:02:11.000Z',
        rawFields: { verb: 'create' }, rawEventRef: 'javascript:alert(1)',
      }],
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withUnsafeRef);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.queryByRole('link', { name: /open raw event/i })).toBeNull();
    expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // Regression: recommendation.suggestedManifests is a real schema field present in the API
  // data but was previously only rendered as a one-line generic notice ("Suggested manifests
  // are attached to the report") instead of the actual manifest content -- a silent content
  // gap. Each manifest must render as a real card: name, type badge, content, undoHint.
  // ---------------------------------------------------------------------------

  test('Regression: renders suggested-manifest cards with name, type badge, content, and undoHint', async () => {
    const withManifests: Verdict = {
      ...fixture,
      recommendation: {
        ...fixture.recommendation,
        suggestedManifests: [
          {
            name: 'isolate-payments-api-7d9f.yaml',
            content: 'kind: NetworkPolicy\nmetadata:\n  name: isolate-payments-api-7d9f',
            type: 'reversible',
            undoHint: 'delete the policy',
          },
          {
            name: 'capture-then-replace.sh',
            content: 'kubectl delete pod -n prod payments-api-7d9f',
            type: 'destructive',
            undoHint: 'step 3 cannot be undone',
          },
        ],
      },
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withManifests);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.getByText('isolate-payments-api-7d9f.yaml')).toBeInTheDocument();
    expect(screen.getByText('capture-then-replace.sh')).toBeInTheDocument();
    // "reversible" also appears in the recommendation's own reversibility badge (fixture's
    // recommendation.reversibility === 'reversible'), so at least one match suffices here.
    expect(screen.getAllByText('reversible').length).toBeGreaterThan(0);
    expect(screen.getByText('destructive')).toBeInTheDocument();
    expect(screen.getByText(/kind: NetworkPolicy/)).toBeInTheDocument();
    expect(screen.getByText(/kubectl delete pod -n prod payments-api-7d9f/)).toBeInTheDocument();
    expect(screen.getByText(/delete the policy/)).toBeInTheDocument();
    expect(screen.getByText(/step 3 cannot be undone/)).toBeInTheDocument();
    // The old generic notice must not remain now that real card content is shown.
    expect(screen.queryByText(/suggested manifests are attached to the report/i)).toBeNull();
  });

  test('Variant: omits the suggested-manifests section entirely when recommendation.suggestedManifests is empty', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture); // fixture.recommendation.suggestedManifests === []

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.queryByText(/suggested manifests are attached to the report/i)).toBeNull();
    expect(screen.queryByText(/suggested manifests/i)).toBeNull();
  });

  test('clicking a manifest Copy button writes its content to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const withManifests: Verdict = {
      ...fixture,
      recommendation: {
        ...fixture.recommendation,
        suggestedManifests: [{ name: 'networkpolicy.yaml', content: 'apiVersion: v1', type: 'reversible' }],
      },
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withManifests);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /copy networkpolicy\.yaml/i }));

    expect(writeText).toHaveBeenCalledWith('apiVersion: v1');
  });

  // ---------------------------------------------------------------------------
  // Regression: confidenceFactors is a new additive schema field (the "WHY CONFIDENCE"
  // breakdown) and the confidence bar's width must track the real verdict.confidence value,
  // not the design source's hardcoded 86% keyframe endpoint (theme.css `cf:shortcut` note).
  // ---------------------------------------------------------------------------

  test('Regression: renders confidenceFactors breakdown and scales the confidence bar to verdict.confidence', async () => {
    const withFactors: Verdict = {
      ...fixture,
      confidence: 0.72,
      confidenceFactors: [
        { delta: -0.08, reason: 'the user has not been asked to confirm the session' },
        { delta: -0.06, reason: 'no Network orbit in v1, so the destination is unverified' },
      ],
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withFactors);

    const { container } = render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.getByText(/-0.08/)).toBeInTheDocument();
    expect(screen.getByText(/the user has not been asked to confirm the session/)).toBeInTheDocument();
    expect(screen.getByText(/-0.06/)).toBeInTheDocument();

    const fill = container.querySelector('.verdict-detail__confidence-bar-fill') as HTMLElement | null;
    expect(fill).not.toBeNull();
    expect(fill!.style.width).toBe('72%');
  });

  test('Variant: renders cleanly with no broken empty section when confidenceFactors is absent', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture); // fixture has no confidenceFactors

    const { container } = render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(container.querySelector('.verdict-detail__confidence-factors')).toBeNull();
    const fill = container.querySelector('.verdict-detail__confidence-bar-fill') as HTMLElement | null;
    expect(fill).not.toBeNull();
    expect(fill!.style.width).toBe('86%'); // fixture.confidence === 0.86
  });

  // ---------------------------------------------------------------------------
  // Regression: affectedAsset.replicas and investigationTrace.steps[].durationSeconds are new
  // additive schema fields; a timeline entry with no evidenceRef (the orchestrator-correlation
  // row, or an unbuilt-orbit "gap" entry) must render with the dashed/hollow-dot treatment.
  // ---------------------------------------------------------------------------

  test('Regression: renders affectedAsset.replicas, per-step durationSeconds, and a dashed style for timeline entries with no evidenceRef', async () => {
    const withNewFields: Verdict = {
      ...fixture,
      affectedAsset: { ...fixture.affectedAsset, replicas: '3 · 2 nominal' },
      investigationTrace: {
        ...fixture.investigationTrace,
        steps: [{ tier: 'SLM', description: 'triage', durationSeconds: 0.4 }],
      },
      timeline: [
        ...fixture.timeline,
        { time: '14:06', orbit: 'Orchestrator', summary: 'Correlated the findings', detail: 'no new evidence' },
      ],
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withNewFields);

    const { container } = render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.getByText(/3 · 2 nominal/)).toBeInTheDocument();
    expect(screen.getByText(/0\.4s/)).toBeInTheDocument();
    expect(container.querySelectorAll('.verdict-detail__timeline-row--gap')).toHaveLength(1);
  });

  // ---------------------------------------------------------------------------
  // Regression: recommendation.reversibility/reversibilityNote are real schema fields
  // (mandated by plan_v1.md per field-coverage.spec.ts) present in the API data but were never
  // rendered in the recommendation section at all.
  // ---------------------------------------------------------------------------

  test('Regression: renders recommendation.reversibility and reversibilityNote', async () => {
    const withReversibility: Verdict = {
      ...fixture,
      recommendation: {
        ...fixture.recommendation,
        reversibility: 'partially_reversible',
        reversibilityNote: 'Deleting the pod is fine; the attached PVC cannot be recovered.',
      },
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withReversibility);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.getByText(/partially_reversible/)).toBeInTheDocument();
    expect(screen.getByText(/PVC cannot be recovered/)).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // Phase 7: "Apply" action + Approve/Reject on VerdictDetail. A human can trigger the
  // approval lifecycle from the control room AND resolve it (approve/reject) from the control
  // room too, without Slack/webhook configured at all.
  // ---------------------------------------------------------------------------

  const withRemediation: Verdict = {
    ...fixture,
    remediationAction: { type: 'DeleteResource', resourceKind: 'RoleBinding', name: 'sa-admin-binding', namespace: 'prod' },
  };

  test('renders the original read-only sentence unchanged when remediationAction is absent (regression)', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture); // fixture has no remediationAction
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(
      screen.getByText('Orbital is read-only and does not act on its own. Nothing below is applied until you apply it.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('apply')).toBeNull();
  });

  test('ADR 0013: a verdict from another cluster shows a Cluster row and never an Apply block, even with remediation on and an action present', async () => {
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ remediation: { enabled: true } });
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue({ ...withRemediation, cluster: 'thaamiru' });
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} clusters={[{ id: 'thaamiru', displayName: 'Thaamiru box' } as apiClient.ClusterSummary]} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    const asset = await screen.findByRole('region', { name: 'affected-asset' });
    expect(within(asset).getByText('cluster')).toBeInTheDocument();
    expect(within(asset).getByText('Thaamiru box')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'apply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(screen.getByText(/Remediation is only available for the cluster Orbital runs in/)).toBeInTheDocument();
  });

  test('a local verdict has no Cluster row, and still gets its Apply block when remediation is on', async () => {
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ remediation: { enabled: true } });
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    const asset = await screen.findByRole('region', { name: 'affected-asset' });
    expect(within(asset).queryByText('cluster')).toBeNull();
    expect(await screen.findByRole('region', { name: 'apply' })).toBeInTheDocument();
  });

  const READ_ONLY_INSTALL_NOTE =
    'Orbital is installed read-only and does not change your cluster. The suggested manifests below are text for you to review and apply yourself.';

  test('remediation disabled: no Apply section or button, the read-only note shows, suggested manifests still render', async () => {
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ remediation: { enabled: false } });
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue({
      ...withRemediation,
      recommendation: {
        ...withRemediation.recommendation,
        suggestedManifests: [{ name: 'sa-admin-binding.yaml', content: 'kind: RoleBinding' }],
      },
    });
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(READ_ONLY_INSTALL_NOTE)).toBeInTheDocument());

    expect(screen.queryByRole('region', { name: 'apply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(screen.getByText(/SUGGESTED MANIFESTS/)).toBeInTheDocument();
  });

  const NO_MANIFESTS_NOTE =
    'Orbital is installed read-only and does not change your cluster. This verdict has no suggested manifests.';
  const withManifest: Verdict = {
    ...withRemediation,
    recommendation: {
      ...withRemediation.recommendation,
      suggestedManifests: [{ name: 'sa-admin-binding.yaml', content: 'kind: RoleBinding' }],
    },
  };

  test('remediation disabled and no suggested manifests: the note does not point at manifests that are not there', async () => {
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ remediation: { enabled: false } });
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(NO_MANIFESTS_NOTE)).toBeInTheDocument());
    expect(screen.queryByText(READ_ONLY_INSTALL_NOTE)).toBeNull();
    expect(screen.queryByText(/SUGGESTED MANIFESTS/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  test('fetchMeta omitting remediation is treated as disabled (fail closed)', async () => {
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withManifest);
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(READ_ONLY_INSTALL_NOTE)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  test('fetchMeta rejecting is treated as disabled (fail closed)', async () => {
    vi.spyOn(apiClient, 'fetchMeta').mockRejectedValue(new Error('meta down'));
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withManifest);
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(READ_ONLY_INSTALL_NOTE)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  test('renders the Apply section with the action summary and an Apply button when remediationAction is present', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(
      screen.getByText('Orbital can apply this recommendation directly, once you approve it below.'),
    ).toBeInTheDocument();
    const applySection = screen.getByLabelText('apply');
    expect(applySection).toBeInTheDocument();
    expect(screen.getByText('Delete RoleBinding sa-admin-binding in prod')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
  });

  test('clicking Apply shows a confirmation modal; confirming calls applyVerdict and then renders Approve/Reject', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    const applyVerdictSpy = vi
      .spyOn(apiClient, 'applyVerdict')
      .mockResolvedValue({ approvalId: 'APR-1', confirmationCode: 'code-xyz' });

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(
      screen.getByText('This will delete RoleBinding sa-admin-binding. This cannot be undone from here. Continue?'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() => expect(applyVerdictSpy).toHaveBeenCalledWith('VRD-0142'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    expect(screen.getByText(/awaiting approval/i)).toBeInTheDocument();
  });

  async function renderPendingApproval() {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    vi.spyOn(apiClient, 'applyVerdict').mockResolvedValue({ approvalId: 'APR-1', confirmationCode: 'code-xyz' });
    const respondSpy = vi.spyOn(apiClient, 'respondToApplyApproval');

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument());

    return respondSpy;
  }

  test('clicking Approve calls respondToApplyApproval with the exact confirmationCode returned by applyVerdict', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue({ accepted: true });

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(respondSpy).toHaveBeenCalledWith('VRD-0142', 'APR-1', 'approve', 'code-xyz'),
    );
  });

  test('clicking Reject calls respondToApplyApproval with "reject" and the same confirmationCode', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue({ accepted: true });

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    await waitFor(() =>
      expect(respondSpy).toHaveBeenCalledWith('VRD-0142', 'APR-1', 'reject', 'code-xyz'),
    );
  });

  test('both Approve/Reject buttons disable immediately on click', async () => {
    const respondSpy = await renderPendingApproval();
    let resolveRespond!: (v: { accepted: true }) => void;
    respondSpy.mockReturnValue(new Promise((resolve) => { resolveRespond = resolve; }));

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();

    await act(async () => {
      resolveRespond({ accepted: true });
    });
  });

  test('a 409-shaped {error} response leaves the buttons disabled (not re-enabled)', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue({ error: 'already_resolved_or_unknown' });

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(respondSpy).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  });

  test('a network-failure undefined response re-enables the buttons', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue(undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(respondSpy).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).not.toBeDisabled());
    expect(screen.getByRole('button', { name: 'Reject' })).not.toBeDisabled();
  });

  test('a 403-shaped {error: "invalid_confirmation_code"} response also leaves the buttons disabled (not re-enabled)', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue({ error: 'invalid_confirmation_code' });

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    await waitFor(() => expect(respondSpy).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  });

  test('a remediation-status SSE event with outcome "approve" hides the Approve/Reject buttons and shows the resolved state', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    vi.spyOn(apiClient, 'applyVerdict').mockResolvedValue({ approvalId: 'APR-1', confirmationCode: 'code-xyz' });

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument());

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('remediation-status', {
        type: 'approved',
        approvalId: 'APR-1',
        verdictId: 'VRD-0142',
        action: withRemediation.remediationAction,
        timestamp: '2026-09-11T14:10:00.000Z',
        channel: 'ui',
      });
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(screen.getByText(/approved/i)).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX cycle 6, Fix 1 (CRITICAL): the modal's "Continue" button has no double-submit
  // guard -- unlike Approve/Reject, which already disable synchronously before their await.
  // ---------------------------------------------------------------------------

  test('the Continue button disables immediately on click (double-submit guard)', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    let resolveApply!: (v: { approvalId: string; confirmationCode: string }) => void;
    vi.spyOn(apiClient, 'applyVerdict').mockReturnValue(
      new Promise((resolve) => {
        resolveApply = resolve;
      }),
    );

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    expect(screen.getByRole('button', { name: /continue/i })).toBeDisabled();

    await act(async () => {
      resolveApply({ approvalId: 'APR-1', confirmationCode: 'code-xyz' });
    });
  });

  // ---------------------------------------------------------------------------
  // REM-FIX cycle 6, Fix 2 (HIGH): silent failure on applyVerdict()/respondToApplyApproval()
  // network/HTTP failure across all 3 call sites -- must console.error and show an inline
  // failure message, matching fetchVerdictById's / copyToClipboard's existing convention.
  // ---------------------------------------------------------------------------

  test('a network-failure undefined response from applyVerdict (Continue) logs and shows an inline error message', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    vi.spyOn(apiClient, 'applyVerdict').mockResolvedValue(undefined);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() => expect(consoleErrorSpy).toHaveBeenCalled());
    expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument();
  });

  test('a network-failure undefined response from respondToApplyApproval (Approve) logs and shows an inline error message', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue(undefined);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(consoleErrorSpy).toHaveBeenCalled());
    expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument();
  });

  test('a network-failure undefined response from respondToApplyApproval (Reject) logs and shows an inline error message', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue(undefined);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    await waitFor(() => expect(consoleErrorSpy).toHaveBeenCalled());
    expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX cycle 6, Fix 3 (HIGH): a 403 invalid_confirmation_code response is a genuine dead
  // end (no imminent SSE update, unlike 409) -- must offer a "Start over" recovery path back to
  // a fresh Apply. 409 must NOT get this recovery option (an SSE update is imminent there).
  // ---------------------------------------------------------------------------

  test('a 403 invalid_confirmation_code response shows a "Start over" button that resets the Apply flow back to a fresh Apply', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue({ error: 'invalid_confirmation_code' });

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(screen.getByRole('button', { name: /start over/i })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /start over/i }));

    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: /start over/i })).toBeNull();
  });

  test('a 409 already_resolved_or_unknown response does NOT show a "Start over" button', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue({ error: 'already_resolved_or_unknown' });

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(respondSpy).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /start over/i })).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX cycle 7, Fix 1 (HIGH): a stale applyNetworkError flag (set by a network-failure
  // Approve/Reject click while applyPhase stays 'pending') must not coexist with a terminal
  // state delivered afterward by a remediation-status SSE event -- e.g. the same approval
  // resolving via Slack/webhook, or the click actually having reached the server despite the
  // response being lost in transit.
  // ---------------------------------------------------------------------------

  test('an SSE remediation-status update clears a stale network-error message instead of showing both', async () => {
    const respondSpy = await renderPendingApproval();
    respondSpy.mockResolvedValue(undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument());

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('remediation-status', {
        type: 'approved',
        approvalId: 'APR-1',
        verdictId: 'VRD-0142',
        action: withRemediation.remediationAction,
        timestamp: '2026-09-11T14:10:00.000Z',
        channel: 'ui',
      });
    });

    await waitFor(() => expect(screen.getByText(/^approved$/i)).toBeInTheDocument());
    expect(screen.queryByText(/couldn't reach the server/i)).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX cycle 8 (root-cause pass): every one of the 4 prior REM-FIX cycles on this file
  // fixed one direction of the same race between direct HTTP responses and the
  // remediation-status SSE stream. This pass replaces the ad-hoc fixes with a single
  // approvalId/applyPhase-ref-tracked reconciliation used consistently by every
  // state-mutating path (SSE handler, applyVerdict() success/failure, handleApplyResponse()).
  // ---------------------------------------------------------------------------

  test('REM-FIX cycle 8, Fix 1 (HIGH): an SSE requested event that arrives before a lost applyVerdict response leaves the pending state intact instead of reverting to a bare Apply button', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    let resolveApply!: (v: undefined) => void;
    vi.spyOn(apiClient, 'applyVerdict').mockReturnValue(
      new Promise((resolve) => {
        resolveApply = resolve;
      }),
    );

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];
    act(() => {
      source.emit('remediation-status', {
        type: 'requested',
        approvalId: 'APR-1',
        verdictId: 'VRD-0142',
        action: withRemediation.remediationAction,
        timestamp: '2026-09-11T14:10:00.000Z',
      });
    });
    await waitFor(() => expect(screen.getByText(/awaiting approval/i)).toBeInTheDocument());

    // The direct HTTP response is now lost (undefined) -- but the request DID reach the server,
    // proven by the SSE 'requested' event above -- so the pending state must survive.
    await act(async () => {
      resolveApply(undefined);
    });

    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(screen.getByText(/awaiting approval/i)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't reach the server/i)).toBeNull();
  });

  test('REM-FIX cycle 8, Fix 2 (HIGH): an SSE requested event alone renders disabled Approve/Reject buttons in a "still confirming" state until confirmationCode arrives from the direct response', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    let resolveApply!: (v: { approvalId: string; confirmationCode: string }) => void;
    vi.spyOn(apiClient, 'applyVerdict').mockReturnValue(
      new Promise((resolve) => {
        resolveApply = resolve;
      }),
    );

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];
    act(() => {
      source.emit('remediation-status', {
        type: 'requested',
        approvalId: 'APR-1',
        verdictId: 'VRD-0142',
        action: withRemediation.remediationAction,
        timestamp: '2026-09-11T14:10:00.000Z',
      });
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
    expect(screen.getByText(/still confirming/i)).toBeInTheDocument();

    await act(async () => {
      resolveApply({ approvalId: 'APR-1', confirmationCode: 'code-xyz' });
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).not.toBeDisabled());
    expect(screen.queryByText(/still confirming/i)).toBeNull();
  });

  test('REM-FIX cycle 8, Fix 3 (HIGH): a terminal SSE event for an abandoned earlier approval (different approvalId) is ignored, not applied to the current live approval', async () => {
    const respondSpy = await renderPendingApproval(); // establishes approvalId APR-1
    respondSpy.mockResolvedValue({ error: 'invalid_confirmation_code' });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start over/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /start over/i })); // abandons APR-1

    vi.spyOn(apiClient, 'applyVerdict').mockResolvedValue({ approvalId: 'APR-2', confirmationCode: 'code-2' });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument());

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];
    act(() => {
      source.emit('remediation-status', {
        type: 'timed_out',
        approvalId: 'APR-1', // stale, abandoned approval -- not the live APR-2
        verdictId: 'VRD-0142',
        action: withRemediation.remediationAction,
        timestamp: '2026-09-11T14:10:00.000Z',
      });
    });

    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.queryByText(/timed out/i)).toBeNull();
  });

  test('REM-FIX cycle 8, Fix 4 (HIGH): an outcome:failure SSE event with errorMessage renders it alongside "Apply failed"', async () => {
    await renderPendingApproval(); // establishes approvalId APR-1
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('remediation-status', {
        type: 'outcome',
        approvalId: 'APR-1',
        verdictId: 'VRD-0142',
        outcome: 'failure',
        errorMessage: 'RBAC denied: cannot delete RoleBinding sa-admin-binding',
        action: withRemediation.remediationAction,
        timestamp: '2026-09-11T14:10:00.000Z',
      });
    });

    expect(screen.getByText(/apply failed/i)).toBeInTheDocument();
    expect(screen.getByText(/RBAC denied: cannot delete RoleBinding sa-admin-binding/)).toBeInTheDocument();
  });

  test('REM-FIX cycle 8, MEDIUM 2: the Cancel button disables while applyVerdict is in flight, matching the Continue button', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    vi.spyOn(apiClient, 'applyVerdict').mockReturnValue(new Promise(() => {})); // never resolves

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    expect(screen.getByRole('button', { name: /cancel/i })).toBeDisabled();
  });

  test('REM-FIX cycle 8, MEDIUM 2: a late applyVerdict success after Start Over resets tracking does not resurrect the pending flow', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    let resolveApply!: (v: { approvalId: string; confirmationCode: string }) => void;
    vi.spyOn(apiClient, 'applyVerdict').mockReturnValue(
      new Promise((resolve) => {
        resolveApply = resolve;
      }),
    );

    const { rerender } = render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    // Simulate the user backing out of this attempt entirely (e.g. via a fresh Start Over path)
    // by navigating away and back to the same id, which resets the local Apply-flow state.
    rerender(<VerdictDetail id="VRD-9999" onBack={() => {}} />);
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    rerender(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument());

    await act(async () => {
      resolveApply({ approvalId: 'APR-1', confirmationCode: 'code-xyz' });
    });

    // The late success from the abandoned attempt must not flip the fresh render back to
    // the pending Approve/Reject flow.
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX cycle 9, Fix 1 (HIGH): the SSE 'requested' event branch sets approvalId and
  // applyPhase('pending') but -- unlike the non-'requested' branch below it -- never clears a
  // stale applyNetworkError/applyResponseError from an earlier failed Continue click that
  // actually reached the server. A 'requested' event is just as authoritative proof that the
  // earlier local HTTP failure was stale as any other event type.
  // ---------------------------------------------------------------------------

  test("REM-FIX cycle 9, Fix 1: an SSE 'requested' event clears a stale network-error message left over from a failed Continue click", async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withRemediation);
    vi.spyOn(apiClient, 'applyVerdict').mockResolvedValue(undefined);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() => expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument());

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    // The request actually did reach the server -- proven by this 'requested' event arriving.
    act(() => {
      source.emit('remediation-status', {
        type: 'requested',
        approvalId: 'APR-1',
        verdictId: 'VRD-0142',
        action: withRemediation.remediationAction,
        timestamp: '2026-09-11T14:10:00.000Z',
      });
    });

    await waitFor(() => expect(screen.getByText(/awaiting approval/i)).toBeInTheDocument());
    expect(screen.queryByText(/couldn't reach the server/i)).toBeNull();
  });

  test('closes its SSE subscription on unmount', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture);

    const { unmount } = render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];
    expect(source.readyState).not.toBe(MockEventSource.CLOSED);

    unmount();
    expect(source.readyState).toBe(MockEventSource.CLOSED);
  });
});
