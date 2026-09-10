import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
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
  // data but was never rendered anywhere in the recommendation section -- a silent content
  // gap, not just a styling gap.
  // ---------------------------------------------------------------------------

  test('Regression: renders "Suggested manifests are attached to the report" when recommendation.suggestedManifests has items', async () => {
    const withManifests: Verdict = {
      ...fixture,
      recommendation: {
        ...fixture.recommendation,
        suggestedManifests: [{ name: 'networkpolicy.yaml', content: 'apiVersion: v1' }],
      },
    };
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(withManifests);

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.getByText(/suggested manifests are attached to the report/i)).toBeInTheDocument();
  });

  test('Variant: omits the suggested-manifests line when recommendation.suggestedManifests is empty', async () => {
    vi.spyOn(apiClient, 'fetchVerdictById').mockResolvedValue(fixture); // fixture.recommendation.suggestedManifests === []

    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());

    expect(screen.queryByText(/suggested manifests are attached to the report/i)).toBeNull();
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
