import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import type { Verdict, VerdictStatus } from '@orbital/core';
import { OrbitalView } from './OrbitalView.js';
import * as apiClient from '../api-client.js';
import { SETUP_STATES } from '../setup-status.js';
import { HEADLINE, setupFixture } from '../setup-status.fixtures.js';

const HEALTH_OK = { degraded: false, lastEntryAt: '2026-10-08T09:00:00.000Z', msSinceLastEntry: 1000, scheduleIntervalMs: 900_000 };

function makeVerdict(overrides: Partial<Verdict> & { id: string; status: VerdictStatus }): Verdict {
  return {
    severity: 'HIGH',
    confidence: 0.8,
    confidenceRationale: 'test',
    issuedAt: '2026-09-09T00:00:00.000Z',
    title: 'test verdict',
    whatHappened: 'test',
    timeline: [{ time: '00:00', orbit: 'Workloads', summary: 'test', detail: 'test' }],
    evidence: [],
    checked: [],
    recommendation: {
      action: 'none',
      suggestedManifests: [],
      blastRadius: 'none',
      reversibility: 'reversible',
    },
    affectedAsset: {},
    investigationTrace: { durationSeconds: 1, costEur: 0.01, steps: [] },
    relatedVerdicts: [],
    ...overrides,
  };
}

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

describe('OrbitalView', () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('renders a server-unreachable state when the initial fetchVerdicts() call rejects, not the default clear state', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockRejectedValue(new Error('network down'));

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText(/orbital server unreachable/i)).toBeDefined();
    });
    expect(screen.queryByText('no open findings')).toBeNull();
  });

  test('ignores an SSE orbit-status event for a non-live orbit (not Workloads or Network)', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    // First prove the pipeline actually updates on a matching-orbit event, so the
    // later "still shows this" assertion has a real (non-default) baseline.
    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Workloads',
        status: 'has-finding',
        findingSummary: 'real workloads finding',
      });
    });
    await waitFor(() => {
      expect(screen.getByText('real workloads finding')).toBeDefined();
    });

    // Now an event for a non-live orbit must be discarded -- the Workloads node must
    // keep showing the prior real finding, not the Orchestrator-orbit summary.
    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Orchestrator',
        status: 'has-finding',
        findingSummary: 'budget halt',
      });
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('real workloads finding')).toBeDefined();
    expect(screen.queryByText('budget halt')).toBeNull();
  });

  test('a Network orbit-status event updates only the Network node, leaving Workloads untouched', async () => {
    const open = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'a real open verdict' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([open]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    // A real verdict is present, so the right rail renders the verdicts list (not the empty
    // state), leaving 'no open findings' unambiguous to the four orbit nodes' own default text.
    await waitFor(() => expect(screen.getAllByText('no open findings')).toHaveLength(4));

    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Network',
        status: 'has-finding',
        findingSummary: 'suspicious egress',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('suspicious egress')).toBeDefined();
    });
    // Workloads, Identity, and Posture must remain at their clear default -- exactly three left.
    expect(screen.getAllByText('no open findings')).toHaveLength(3);
    expect(screen.getAllByText('Workloads').length).toBeGreaterThan(0);
    expect(screen.getByText('Network')).toBeDefined();
  });

  test('both orbit nodes render simultaneously with independent clear/finding visuals', async () => {
    const open = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'a real open verdict' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([open]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Workloads',
        status: 'clear',
        findingSummary: 'no open findings',
      });
      source.emit('orbit-status', {
        orbitName: 'Network',
        status: 'has-finding',
        findingSummary: 'port-scan detected',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('port-scan detected')).toBeDefined();
    });
    // Workloads (explicitly clear), Identity (default clear), and Posture (default clear) are
    // all still 'no open findings'.
    expect(screen.getAllByText('no open findings')).toHaveLength(3);
    expect(screen.getAllByText('Workloads').length).toBeGreaterThan(0);
    expect(screen.getByText('Network')).toBeDefined();
  });

  test('an Identity orbit-status event updates only the Identity node, leaving Workloads/Network untouched', async () => {
    const open = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'a real open verdict' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([open]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    // All 4 live orbits start clear.
    await waitFor(() => expect(screen.getAllByText('no open findings')).toHaveLength(4));

    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Identity',
        status: 'has-finding',
        findingSummary: 'privilege escalation',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('privilege escalation')).toBeDefined();
    });
    // Workloads, Network, and Posture must remain at their clear default -- exactly three left.
    expect(screen.getAllByText('no open findings')).toHaveLength(3);
    expect(screen.getAllByText('Workloads').length).toBeGreaterThan(0);
    expect(screen.getByText('Network')).toBeDefined();
  });

  test('a Posture orbit-status event updates only the Posture node, leaving Workloads/Network/Identity untouched', async () => {
    const open = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'a real open verdict' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([open]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    // All 4 live orbits start clear.
    await waitFor(() => expect(screen.getAllByText('no open findings')).toHaveLength(4));

    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Posture',
        status: 'has-finding',
        findingSummary: 'privileged pod detected',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('privileged pod detected')).toBeDefined();
    });
    // Workloads, Network, and Identity must remain at their clear default -- exactly three left.
    expect(screen.getAllByText('no open findings')).toHaveLength(3);
    expect(screen.getAllByText('Workloads').length).toBeGreaterThan(0);
    expect(screen.getByText('Network')).toBeDefined();
    expect(screen.getByText('Identity')).toBeDefined();
    expect(screen.getByText('Posture')).toBeDefined();
  });

  test('all four live nodes render simultaneously with independent clear/finding visuals when all 4 emit distinct statuses', async () => {
    const open = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'a real open verdict' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([open]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orbit-status', { orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' });
      source.emit('orbit-status', { orbitName: 'Network', status: 'has-finding', findingSummary: 'port-scan detected' });
      source.emit('orbit-status', {
        orbitName: 'Identity',
        status: 'has-finding',
        findingSummary: 'impossible travel login',
      });
      source.emit('orbit-status', {
        orbitName: 'Posture',
        status: 'has-finding',
        findingSummary: 'privileged pod detected',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('port-scan detected')).toBeDefined();
    });
    expect(screen.getByText('impossible travel login')).toBeDefined();
    expect(screen.getByText('privileged pod detected')).toBeDefined();
    // Workloads is the only one still clear -- unique text now.
    expect(screen.getByText('no open findings')).toBeDefined();
    expect(screen.getAllByText('Workloads').length).toBeGreaterThan(0);
    expect(screen.getByText('Network')).toBeDefined();
    expect(screen.getByText('Identity')).toBeDefined();
    expect(screen.getByText('Posture')).toBeDefined();
  });

  test('Regression: the rendered DOM contains zero unbuilt-orbit nodes now that Posture is live', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);

    // The headline is no longer unconditional: it shows only once the server says nothing_found.
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('nothing_found') }));
    await waitFor(() => expect(screen.getByText('Nothing needs your attention')).toBeDefined());
    expect(container.querySelectorAll('.ov-orbit-node--unbuilt')).toHaveLength(0);
  });

  test('when only Network has a finding, the aggregate hasFinding drives the orchestrator badge and exactly one flow line targets the Network node', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Network',
        status: 'has-finding',
        findingSummary: 'port-scan detected',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('port-scan detected')).toBeDefined();
    });

    // Orchestrator badge must show its "finding" (live) variant, not idle.
    expect(container.querySelector('.ov-orch-badge--live')).not.toBeNull();
    expect(container.querySelector('.ov-orch-badge--idle')).toBeNull();

    // Exactly one flow line renders, and it targets the Network node's own position
    // (translate(400 560)), not the Workloads node's (551 238).
    const flowLines = container.querySelectorAll('line.flow');
    expect(flowLines).toHaveLength(1);
    expect(flowLines[0].getAttribute('x2')).toBe('400');
    expect(flowLines[0].getAttribute('y2')).toBe('560');
  });

  test('when only Posture has a finding, exactly one flow line targets the Posture node\'s own position (translate(608 505)), not the plan\'s stale first-pass estimate', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orbit-status', {
        orbitName: 'Posture',
        status: 'has-finding',
        findingSummary: 'default-deny gap detected',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('default-deny gap detected')).toBeDefined();
    });

    // Exactly one flow line renders, and it targets the Posture node's own rendered
    // position (translate(608 505)), matching FLOW_TARGETS.Posture.{x,y}.
    const flowLines = container.querySelectorAll('line.flow');
    expect(flowLines).toHaveLength(1);
    expect(flowLines[0].getAttribute('x2')).toBe('608');
    expect(flowLines[0].getAttribute('y2')).toBe('505');
  });

  test('Regression: FLOW_TARGETS for every live orbit matches that orbit\'s own rendered translate(...) position', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    for (const orbitName of ['Workloads', 'Network', 'Identity', 'Posture']) {
      // Short enough to stay under MAX_FINDING_SUMMARY_CHARS (25, Posture's own tightest
      // safe boundary) for every orbit name -- this test asserts FLOW_TARGETS/transform
      // matching, not truncation, so an untruncated exact-text match must hold here.
      act(() => {
        source.emit('orbit-status', {
          orbitName,
          status: 'has-finding',
          findingSummary: `${orbitName} finding`,
        });
      });

      await waitFor(() => {
        expect(screen.getByText(`${orbitName} finding`)).toBeDefined();
      });

      const node = Array.from(container.querySelectorAll('g.ov-orbit-node')).find((n) =>
        n.textContent?.includes(orbitName),
      );
      expect(node).toBeDefined();
      const match = node!.getAttribute('transform')?.match(/translate\((\d+) (\d+)\)/);
      expect(match).not.toBeNull();
      const [, expectedX, expectedY] = match!;

      // Other orbits from earlier loop iterations may still be has-finding, so assert a
      // matching flow line EXISTS rather than that exactly one line renders.
      const matchingLine = Array.from(container.querySelectorAll('line.flow')).find(
        (line) => line.getAttribute('x2') === expectedX && line.getAttribute('y2') === expectedY,
      );
      expect(matchingLine).toBeDefined();
    }
  });

  test('filters the verdicts panel to Open/Investigating, excluding Resolved and Dismissed', async () => {
    const open = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'open finding' });
    const investigating = makeVerdict({ id: 'VRD-2', status: 'Investigating', title: 'investigating finding' });
    const resolved = makeVerdict({ id: 'VRD-3', status: 'Resolved', title: 'resolved finding' });
    const dismissed = makeVerdict({ id: 'VRD-4', status: 'Dismissed', title: 'dismissed finding' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([open, investigating, resolved, dismissed]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(screen.getByText('open finding')).toBeDefined());
    expect(screen.getByText('investigating finding')).toBeDefined();
    expect(screen.queryByText('resolved finding')).toBeNull();
    expect(screen.queryByText('dismissed finding')).toBeNull();
  });

  test('reconciles verdicts with a fresh fetch when the SSE connection opens, replacing prior state', async () => {
    const initial = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'first fetch' });
    const reconciled = makeVerdict({ id: 'VRD-2', status: 'Open', title: 'reconciled fetch' });
    const fetchSpy = vi
      .spyOn(apiClient, 'fetchVerdicts')
      .mockResolvedValueOnce([initial])
      .mockResolvedValueOnce([reconciled]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(screen.getByText('first fetch')).toBeDefined());
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    act(() => {
      MockEventSource.instances[0].emit('open');
    });

    await waitFor(() => expect(screen.getByText('reconciled fetch')).toBeDefined());
    expect(screen.queryByText('first fetch')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  // ---------------------------------------------------------------------------
  // REM-FIX CRITICAL (post-close holistic recheck, finding 2): the UI previously had no way
  // to learn the orchestrator itself had gone stale/dead -- distinct from the feed-degraded
  // indicator above, which is about the browser's own SSE connection, not the pipeline behind
  // it.
  // ---------------------------------------------------------------------------

  test('shows an orchestrator-stale banner when an orchestrator-health event reports degraded:true', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orchestrator-health', {
        degraded: true, lastEntryAt: '2026-09-09T00:00:00.000Z', msSinceLastEntry: 999_999, scheduleIntervalMs: 60_000,
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/orchestrator hasn.t reported/i)).toBeDefined();
    });
    expect(screen.queryByText(/feed degraded/i)).toBeNull();
  });

  test('does not show the orchestrator-stale banner when an orchestrator-health event reports degraded:false', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orchestrator-health', {
        degraded: false, lastEntryAt: '2026-09-09T00:00:00.000Z', msSinceLastEntry: 1_000, scheduleIntervalMs: 60_000,
      });
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/orchestrator hasn.t reported/i)).toBeNull();
  });

  test('shows a feed-degraded indicator on a transient SSE error without moving to the full error state', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];
    source.readyState = MockEventSource.CONNECTING;
    act(() => {
      source.emit('error');
    });

    await waitFor(() => {
      expect(screen.getByText(/feed degraded/i)).toBeDefined();
    });
    expect(screen.queryByText(/live data unavailable/i)).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // Real-design rebuild: the right-rail severity filter chips (All/High/Medium)
  // now perform real client-side filtering of the rendered verdict list, not
  // decorative styling.
  // ---------------------------------------------------------------------------

  test('Regression: severity filter chips narrow the rendered verdict list to the selected severity', async () => {
    const high = makeVerdict({ id: 'VRD-1', status: 'Open', severity: 'HIGH', title: 'high severity finding' });
    const medium = makeVerdict({ id: 'VRD-2', status: 'Open', severity: 'MEDIUM', title: 'medium severity finding' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([high, medium]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(screen.getByText('high severity finding')).toBeDefined());
    expect(screen.getByText('medium severity finding')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'High' }));
    expect(screen.getByText('high severity finding')).toBeDefined();
    expect(screen.queryByText('medium severity finding')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Medium' }));
    expect(screen.queryByText('high severity finding')).toBeNull();
    expect(screen.getByText('medium severity finding')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByText('high severity finding')).toBeDefined();
    expect(screen.getByText('medium severity finding')).toBeDefined();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX (live-QA bug): a real verdict title easily runs 50+ characters, but the
  // Workloads orbit-node SVG <text> that renders findingSummary has no width constraint
  // or wrap/clip behavior of its own -- it must be truncated before render or it bleeds
  // past the canvas into the right-rail verdicts panel divider.
  // ---------------------------------------------------------------------------

  test('Regression: a long finding summary is truncated with an ellipsis instead of overflowing the orbit node', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    const longSummary = 'Unknown mining binary running in pod payments-api-7d9f in prod namespace';

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orbit-status', { orbitName: 'Workloads', status: 'has-finding', findingSummary: longSummary });
    });

    await waitFor(() => {
      expect(screen.queryByText(longSummary)).toBeNull();
    });
    const rendered = screen.getByText((content) => content.endsWith('…') && content.length < longSummary.length, { selector: 'text' });
    expect(rendered.textContent).not.toBeNull();
    expect(rendered.textContent!.length).toBeLessThanOrEqual(30);
    expect(longSummary.startsWith(rendered.textContent!.slice(0, -1))).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // REM-FIX (adversarial re-hunt, closing sweep): MAX_FINDING_SUMMARY_CHARS is a single
  // budget shared by ALL live orbit nodes, but Posture's node (translate(608 505)) sits
  // further right than Workloads' (translate(551 238)) -- its own safe-character boundary
  // is tighter (~25 chars, not ~30). The Workloads-only tests above never exercised this.
  // ---------------------------------------------------------------------------

  test("Regression: a long finding summary at the Posture node is truncated within Posture's own (tighter) safe-character boundary", async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    const longSummary = 'Unknown mining binary running in pod payments-api-7d9f in prod namespace';

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orbit-status', { orbitName: 'Posture', status: 'has-finding', findingSummary: longSummary });
    });

    await waitFor(() => {
      expect(screen.queryByText(longSummary)).toBeNull();
    });
    const rendered = screen.getByText((content) => content.endsWith('…') && content.length < longSummary.length, { selector: 'text' });
    expect(rendered.textContent).not.toBeNull();
    expect(rendered.textContent!.length).toBeLessThanOrEqual(25);
    expect(longSummary.startsWith(rendered.textContent!.slice(0, -1))).toBe(true);
  });

  test('Variant: a short finding summary that already fits renders unchanged, with no spurious truncation', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    const shortSummary = '3 findings · 1 correlated';

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0];

    act(() => {
      source.emit('orbit-status', { orbitName: 'Workloads', status: 'has-finding', findingSummary: shortSummary });
    });

    await waitFor(() => {
      expect(screen.getByText(shortSummary)).toBeDefined();
    });
    // Scoped to the orbit nodes' SVG text: the rail's "Checking Orbital status…" placeholder also has an ellipsis.
    expect(screen.queryByText(/…/, { selector: 'text' })).toBeNull();
  });

  test('Variant: the retry button on the server-unreachable state re-triggers the verdict fetch', async () => {
    const ready = makeVerdict({ id: 'VRD-1', status: 'Open', title: 'recovered finding' });
    const fetchSpy = vi
      .spyOn(apiClient, 'fetchVerdicts')
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([ready]);

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(screen.getByText(/orbital server unreachable/i)).toBeDefined());
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('recovered finding')).toBeDefined());
    expect(screen.queryByText(/orbital server unreachable/i)).toBeNull();
  });
});

describe('OrbitalView cluster header, grouping and filters', () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('shows the cluster name, flavour and node count from /api/meta, and nothing invented', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ clusterName: 'ovh-k3s', flavour: 'k3s', nodes: 1 });

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(screen.getAllByText('ovh-k3s').length).toBeGreaterThan(0));
    expect(screen.getByText(/k3s · 1 node$/)).toBeDefined();
    expect(screen.queryByText(/pods/)).toBeNull();
    expect(screen.queryByText(/prod-eu-west/)).toBeNull();
    expect(screen.queryByText(/AKS/)).toBeNull();
  });

  test('omits the cluster header entirely when the server reports nothing', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(screen.getByText(/open issues/)).toBeDefined());
    expect(container.querySelector('.ov-topbar__cluster')).toBeNull();
    expect(screen.queryByText(/prod-eu-west/)).toBeNull();
  });

  test('collapses repeats of the same finding into one row with a count', async () => {
    const repeats = [1, 2, 3, 4].map((n) =>
      makeVerdict({ id: 'VRD-R' + n, status: 'Open', title: 'Repeated finding', issuedAt: '2026-09-09T00:0' + n + ':00.000Z' }),
    );
    const other = makeVerdict({ id: 'VRD-O', status: 'Open', title: 'Another finding', issuedAt: '2026-09-08T00:00:00.000Z' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([...repeats, other]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await waitFor(() => expect(screen.getByText('Another finding')).toBeDefined());
    expect(screen.getAllByText('Repeated finding')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /4 reports/ })).toBeDefined();
    // Header counts distinct issues, not raw reports.
    expect(screen.getByText(/2/, { selector: '.ov-topbar__verdict-count' })).toBeDefined();
    expect(screen.getByText(/5 reports/)).toBeDefined();
  });

  test('filter chips expose their state and High includes CRITICAL verdicts', async () => {
    const critical = makeVerdict({ id: 'VRD-C', status: 'Open', severity: 'CRITICAL', title: 'Critical thing' });
    const medium = makeVerdict({ id: 'VRD-M', status: 'Open', severity: 'MEDIUM', title: 'Medium thing', issuedAt: '2026-09-08T00:00:00.000Z' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([critical, medium]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    render(<OrbitalView onSelectVerdict={() => {}} />);

    const high = await screen.findByRole('button', { name: 'High' });
    expect(high.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(high);
    expect(high.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Critical thing')).toBeDefined();
    expect(screen.queryByText('Medium thing')).toBeNull();
  });
  test('leads with the worst issue, shows a family headline with the specific title beneath it', async () => {
    const older = makeVerdict({
      id: 'VRD-X-2026-10-04T20:58:19.239Z-0c5eba5d',
      status: 'Open',
      severity: 'CRITICAL',
      title: 'Critical: finance-web Pod Exposing Sensitive Config Files',
      issuedAt: '2026-10-04T01:00:00.000Z',
    });
    const newer = makeVerdict({
      id: 'VRD-P',
      status: 'Open',
      severity: 'MEDIUM',
      title: 'Transient readiness probe failure on pulse-api during startup',
      issuedAt: '2026-10-04T23:00:00.000Z',
      affectedAsset: { namespace: 'apps', pod: 'pulse-api-1' },
    });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([newer, older]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);

    await screen.findByText('Critical: finance-web Pod Exposing Sensitive Config Files');
    // The older CRITICAL issue is the expanded card, ahead of the newer MEDIUM one.
    expect(container.querySelector('.verdict-card--expanded')?.textContent).toContain('CRITICAL');
    // Family headline + specific title, plus chips for where it lives.
    expect(screen.getByText('Readiness probe failing')).toBeDefined();
    expect(screen.getByText('Transient readiness probe failure on pulse-api during startup')).toBeDefined();
    expect(screen.getByText('ns/apps')).toBeDefined();
    expect(screen.getByText('pulse-api-1')).toBeDefined();
    // The raw verdict id is not printed on the card; it is behind a copy button.
    expect(screen.queryByText(/0c5eba5d/)).toBeNull();
    expect(screen.getByRole('button', { name: /Copy verdict ID VRD-X/ })).toBeDefined();
  });

  test('folded reports stay reachable: the toggle lists every member and each opens its verdict', async () => {
    const onSelect = vi.fn();
    const a = makeVerdict({ id: 'VRD-A', status: 'Open', title: 'Readiness probe failing on a', issuedAt: '2026-10-04T02:00:00.000Z' });
    const b = makeVerdict({ id: 'VRD-B', status: 'Open', title: 'Readiness probe failing on b', issuedAt: '2026-10-04T01:00:00.000Z' });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([a, b]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    render(<OrbitalView onSelectVerdict={onSelect} />);

    const toggle = await screen.findByRole('button', { name: /2 reports/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Readiness probe failing on b', { selector: '.verdict-card__report-title' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByText('Readiness probe failing on b', { selector: '.verdict-card__report-title' }));
    expect(onSelect).toHaveBeenCalledWith('VRD-B');
  });

  test('a folded group does not present one report pod as the whole issue', async () => {
    const mk = (id: string, pod: string) =>
      makeVerdict({ id, status: 'Open', title: 'Readiness probe failing on ' + pod, affectedAsset: { namespace: 'apps', pod } });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([mk('VRD-1', 'pod-one'), mk('VRD-2', 'pod-two')]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    render(<OrbitalView onSelectVerdict={() => {}} />);

    await screen.findByRole('button', { name: /2 reports/ });
    expect(screen.queryByText('pod-one', { selector: '.verdict-card__chip' })).toBeNull();
    expect(screen.queryByText('pod-two', { selector: '.verdict-card__chip' })).toBeNull();
  });

  const FAILING_HEALTH = {
    degraded: false, lastEntryAt: '2026-10-06T08:38:50.000Z', msSinceLastEntry: 1000, scheduleIntervalMs: 900_000,
    investigations: {
      failing: true, failedInWindow: 10, lastFailureAt: '2026-10-06T08:38:50.000Z',
      cause: 'the model provider account is out of credit (billing)', lastFindingAt: '2026-10-04T20:58:19.000Z',
    },
  };

  test('says plainly that Orbital is not investigating, with the cause and how old the findings are', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([makeVerdict({ id: 'VRD-OLD', status: 'Open', title: 'an old finding' })]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    act(() => MockEventSource.instances[0].emit('orchestrator-health', FAILING_HEALTH));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Orbital is not investigating');
    expect(alert.textContent).toContain('the model provider account is out of credit (billing)');
    expect(alert.textContent).toMatch(/last real finding .* ago/);
    // The header must not claim the shield is active while it is blind.
    expect(screen.queryByText(/Shield active/)).toBeNull();
    expect(screen.getByText(/Investigations failing/)).toBeDefined();
  });

  test('does not claim a cause it does not know', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...FAILING_HEALTH, investigations: { ...FAILING_HEALTH.investigations, cause: null } }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Orbital is not investigating');
    expect(alert.textContent).toContain('check the orchestrator logs');
  });

  test('a healthy investigations signal leaves the normal Shield active status alone', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});

    render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    act(() => MockEventSource.instances[0].emit('orchestrator-health', {
      ...FAILING_HEALTH, investigations: { failing: false, failedInWindow: 0, lastFailureAt: null, cause: null, lastFindingAt: null },
    }));

    await screen.findByText(/Shield active/);
    expect(screen.queryByText(/Orbital is not investigating/)).toBeNull();
  });

  test('the header offers Scan all once the view has loaded', async () => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
    render(<OrbitalView onSelectVerdict={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Scan all' })).toBeDefined();
  });
  describe('setup status (first-run honesty)', () => {
    test('with no health event the rail says it is checking, never "Nothing needs your attention"', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      await screen.findByText('Checking Orbital status…');
      expect(screen.queryByText('Nothing needs your attention')).toBeNull();
    });

    test.each(SETUP_STATES)('PP6: with 0 verdicts and state %s, the all-clear headline shows iff the state is nothing_found', async (state) => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture(state) }));
      await waitFor(() => expect(container.querySelector(`[data-setup-state="${state}"]`)).not.toBeNull());
      expect(screen.queryByText('Nothing needs your attention') !== null).toBe(state === 'nothing_found');
    });

    test('the topbar says the first scan is in progress while waiting', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('waiting_for_first_scan') }));
      await screen.findByText('Starting · first scan in progress');
      expect(screen.queryByText(/Shield active/)).toBeNull();
    });

    test('the topbar says the spend cap paused Orbital', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('daily_cap_reached') }));
      await screen.findByText('Paused · spend cap reached until 00:00 UTC');
      expect(screen.queryByText(/Shield active/)).toBeNull();
    });

    test('open verdicts plus a reached spend cap show a banner saying the findings may be out of date', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([makeVerdict({ id: 'VRD-OLD', status: 'Open', title: 'an old finding' })]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('daily_cap_reached') }));
      const banner = await waitFor(() => {
        const el = container.querySelector('.orbital-view__spend-cap-banner');
        expect(el).not.toBeNull();
        return el!;
      });
      expect(banner.getAttribute('role')).toBe('alert');
      expect(banner.textContent).toBe('Spend cap reached. Investigations are paused until 00:00 UTC; the findings below may be out of date.');
    });

    test.each(['rbac_denied', 'model_rejected', 'stale', 'partially_degraded'] as const)(
      'an old open verdict does not hide state %s: a role=alert banner shows its headline',
      async (state) => {
        vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([makeVerdict({ id: 'VRD-OLD', status: 'Open', title: 'an old finding' })]);
        vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
        const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
        await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
        act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture(state) }));
        const banner = await waitFor(() => {
          const el = container.querySelector('.orbital-view__setup-banner');
          expect(el).not.toBeNull();
          return el!;
        });
        expect(banner.getAttribute('role')).toBe('alert');
        expect(banner.textContent).toContain(HEADLINE[state]);
        expect(banner.getAttribute('data-setup-state')).toBe(state);
      },
    );

    test.each(['nothing_found', 'healthy', 'waiting_for_first_scan', 'daily_cap_reached'] as const)(
      'no generic setup banner for state %s with an open verdict',
      async (state) => {
        vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([makeVerdict({ id: 'VRD-OLD', status: 'Open', title: 'an old finding' })]);
        vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
        const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
        await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
        act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture(state) }));
        await screen.findByText(/an old finding/);
        expect(container.querySelector('.orbital-view__setup-banner')).toBeNull();
      },
    );

    test('with 0 verdicts the panel carries the state and the generic banner does not duplicate it', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('rbac_denied') }));
      await screen.findByText(HEADLINE.rbac_denied);
      expect(container.querySelector('.orbital-view__setup-banner')).toBeNull();
    });

    test('a quiet orbit whose checks are not completing does not look healthy', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      // setupFixture: Workloads ok, Network partial, Identity failing, Posture pending.
      act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('investigations_failing') }));
      await screen.findByText('checks failing');
      expect(screen.getByText('some checks failed')).toBeTruthy();
      expect(screen.getByText('waiting for first scan')).toBeTruthy();
      // Only the orbit that ran cleanly says it found nothing.
      expect(screen.getAllByText('no open findings')).toHaveLength(1);
    });

    test('the partial-degradation banner says how many checks failed and why', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([makeVerdict({ id: 'VRD-OLD', status: 'Open', title: 'an old finding' })]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      act(() =>
        MockEventSource.instances[0].emit('orchestrator-health', {
          ...HEALTH_OK,
          investigations: { failing: false, degraded: true, cause: 'the model returned JSON, but not in the shape that was asked for' },
          setup: setupFixture('partially_degraded', { detail: '1 of 30 checks did not complete in the last scan.' }),
        }),
      );
      const banner = await waitFor(() => {
        const el = container.querySelector('.orbital-view__setup-banner');
        expect(el).not.toBeNull();
        return el!;
      });
      expect(banner.textContent).toContain('1 of 30 checks did not complete in the last scan.');
      expect(banner.textContent).toContain('Cause: the model returned JSON, but not in the shape that was asked for.');
      expect(banner.textContent).toContain('The findings below may be out of date.');
    });

    test('a cluster configuration error says remote clusters are not loaded', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      const clusters = [
        {
          id: 'local', displayName: 'This cluster', kind: 'in-cluster' as const, state: 'local' as const, namespaces: [], message: null,
          lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null,
          configError: 'The clusters values could not be read, so remote clusters are not loaded.',
        },
      ];
      const { container } = render(<OrbitalView onSelectVerdict={() => {}} clusters={clusters} />);
      const banner = await waitFor(() => {
        const el = container.querySelector('.orbital-view__cluster-config-banner');
        expect(el).not.toBeNull();
        return el!;
      });
      expect(banner.getAttribute('role')).toBe('alert');
      expect(banner.textContent).toBe('Remote clusters are not loaded. The clusters values could not be read, so remote clusters are not loaded.');
    });

    test('no spend-cap banner without open verdicts or without the cap state', async () => {
      vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
      vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
      const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('daily_cap_reached') }));
      await screen.findByText('Paused · spend cap reached until 00:00 UTC');
      expect(container.querySelector('.orbital-view__spend-cap-banner')).toBeNull();
    });
  });
});

describe('OrbitalView namespace filter and summary (ADR 0011)', () => {
  const inNs = (id: string, namespace: string | undefined, title: string) =>
    makeVerdict({ id, status: 'Open', title, affectedAsset: namespace ? { namespace } : {} });

  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('with several namespaces in scope, a Namespace select filters the open findings', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'all', namespaces: ['team-a', 'team-b'] });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([
      inNs('VRD-A', 'team-a', 'finding in alpha'), inNs('VRD-B', 'team-b', 'finding in bravo'),
    ]);
    render(<OrbitalView onSelectVerdict={() => {}} />);
    await screen.findByText(/finding in alpha/);
    expect(screen.getByText(/finding in bravo/)).toBeDefined();

    fireEvent.change(await screen.findByLabelText('Namespace'), { target: { value: 'team-b' } });
    await waitFor(() => expect(screen.queryByText(/finding in alpha/)).toBeNull());
    expect(screen.getByText(/finding in bravo/)).toBeDefined();
  });

  test('the per-namespace summary lists counts and clicking a row sets the filter', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'all', namespaces: ['team-a', 'team-b', 'team-c'] });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([
      inNs('VRD-A', 'team-a', 'finding in alpha'), inNs('VRD-B', 'team-b', 'finding in bravo'), inNs('VRD-B2', 'team-b', 'second in bravo'),
    ]);
    render(<OrbitalView onSelectVerdict={() => {}} />);
    const list = await screen.findByRole('list', { name: 'Open findings by namespace' });
    const buttons = Array.from(list.querySelectorAll('button')).map((b) => b.textContent);
    expect(buttons[0]).toContain('team-b');
    expect(buttons[0]).toContain('2 open');
    expect(buttons[2]).toContain('team-c');
    expect(buttons[2]).toContain('0 open');

    fireEvent.click(list.querySelectorAll('button')[1]!);
    await waitFor(() => expect(screen.queryByText(/finding in bravo/)).toBeNull());
    expect(screen.getByText(/finding in alpha/)).toBeDefined();
  });

  test('a namespace without open findings says so instead of showing the setup panel', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'all', namespaces: ['team-a', 'team-b'] });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([inNs('VRD-A', 'team-a', 'finding in alpha')]);
    render(<OrbitalView onSelectVerdict={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Namespace'), { target: { value: 'team-b' } });
    await screen.findByText('No open findings in namespace team-b.');
  });

  test('with a single namespace in scope, neither control renders', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'single', namespaces: ['apps'] });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([inNs('VRD-A', 'apps', 'finding in apps')]);
    render(<OrbitalView onSelectVerdict={() => {}} />);
    await screen.findByText(/finding in apps/);
    expect(screen.queryByLabelText('Namespace')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Open findings by namespace' })).toBeNull();
  });

  test('an unavailable scope renders no controls and the findings as before', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([inNs('VRD-A', undefined, 'finding without namespace')]);
    render(<OrbitalView onSelectVerdict={() => {}} />);
    await screen.findByText(/finding without namespace/);
    expect(screen.queryByLabelText('Namespace')).toBeNull();
  });
});

describe('OrbitalView API-server banner (ADR 0012 D3)', () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({});
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const HEADLINES = {
    unreachable: 'Orbital cannot reach the Kubernetes API server.',
    unauthorized: "The Kubernetes API server rejected Orbital's credentials.",
    tls: 'Orbital cannot establish a trusted TLS connection to the Kubernetes API server.',
    error: 'The Kubernetes API server check failed.',
  } as const;

  test.each(['unreachable', 'unauthorized', 'tls', 'error'] as const)('state %s shows an alert with its own accurate headline and the hint', async (state) => {
    vi.spyOn(apiClient, 'fetchHealth').mockResolvedValue({ apiServer: { state, checkedAt: null, hint: 'HINT-TEXT' } });
    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
    const alert = await screen.findByText(new RegExp(`^${HEADLINES[state].replace(/[.']/g, '\\$&')} HINT-TEXT`));
    expect(alert.getAttribute('role')).toBe('alert');
    // only the unreachable state may claim the server cannot be reached
    const claimsUnreachable = /cannot reach the Kubernetes API server/.test(container.textContent ?? '');
    expect(claimsUnreachable).toBe(state === 'unreachable');
  });

  test('the investigations-failing banner does not stack on the API banner when the cause is the Kubernetes API', async () => {
    vi.spyOn(apiClient, 'fetchHealth').mockResolvedValue({ apiServer: { state: 'unreachable', checkedAt: null, hint: 'H' } });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const failing = (cause: string) => ({
      ...HEALTH_OK,
      investigations: { failing: true, failedInWindow: 4, lastFailureAt: '2026-10-06T08:38:50.000Z', cause, lastFindingAt: null },
    });
    act(() => MockEventSource.instances[0].emit('orchestrator-health', failing('the Kubernetes API server is unreachable (check network.kubernetesServiceCIDR)')));
    await screen.findByText(/Orbital cannot reach the Kubernetes API server/);
    expect(container.querySelector('.orbital-view__investigations-failing-banner')).toBeNull();
    act(() => MockEventSource.instances[0].emit('orchestrator-health', failing("the Kubernetes API rejected Orbital's service account token")));
    await waitFor(() => expect(container.querySelector('.orbital-view__investigations-failing-banner')).toBeNull());
    // an unrelated cause still shows its own banner next to the API alert
    act(() => MockEventSource.instances[0].emit('orchestrator-health', failing('the model provider account is out of credit (billing)')));
    await waitFor(() => expect(container.querySelector('.orbital-view__investigations-failing-banner')).not.toBeNull());
  });

  test.each(['ok', 'pending', 'not-in-cluster'] as const)('state %s shows no alert', async (state) => {
    const spy = vi.spyOn(apiClient, 'fetchHealth').mockResolvedValue({ apiServer: { state, checkedAt: null, hint: null } });
    render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByText(/Orbital cannot reach the Kubernetes API server/)).toBeNull();
  });

  test('an unavailable /health (undefined) shows no alert', async () => {
    const spy = vi.spyOn(apiClient, 'fetchHealth').mockResolvedValue(undefined);
    render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByText(/Orbital cannot reach the Kubernetes API server/)).toBeNull();
  });

  test('polls /health again every 60 s and clears the alert once the API is reachable', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spy = vi.spyOn(apiClient, 'fetchHealth')
      .mockResolvedValueOnce({ apiServer: { state: 'unreachable', checkedAt: null, hint: 'H' } })
      .mockResolvedValue({ apiServer: { state: 'ok', checkedAt: null, hint: null } });
    render(<OrbitalView onSelectVerdict={() => {}} />);
    await screen.findByText(/Orbital cannot reach the Kubernetes API server/);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(screen.queryByText(/Orbital cannot reach the Kubernetes API server/)).toBeNull());
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test('the generic kube_api_unreachable banner does not duplicate the alert when verdicts exist', async () => {
    vi.spyOn(apiClient, 'fetchHealth').mockResolvedValue({ apiServer: { state: 'unreachable', checkedAt: null, hint: 'H' } });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([makeVerdict({ id: 'VRD-1', status: 'Open', title: 'a finding' })]);
    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    act(() => MockEventSource.instances[0].emit('orchestrator-health', { ...HEALTH_OK, setup: setupFixture('kube_api_unreachable') }));
    await screen.findByText(/Orbital cannot reach the Kubernetes API server/);
    expect(container.querySelector('.orbital-view__setup-banner')).toBeNull();
  });
});

describe('OrbitalView across clusters (ADR 0013)', () => {
  const base = { namespaces: [], lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null };
  const localC: apiClient.ClusterSummary = { ...base, id: 'local', displayName: 'ovh-k3s', kind: 'in-cluster', state: 'local', message: null };
  const remoteC: apiClient.ClusterSummary = { ...base, id: 'thaamiru', displayName: 'Thaamiru box', kind: 'remote', state: 'reachable', message: null };
  const localV = makeVerdict({ id: 'VRD-L', status: 'Open', title: 'local finding', fingerprint: 'fp-local000001' });
  const remoteV = makeVerdict({ id: 'VRD-R', status: 'Open', title: 'remote finding', cluster: 'thaamiru', fingerprint: 'fp-remote00001' });

  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ clusterName: 'ovh-k3s', flavour: 'k3s', nodes: 1 });
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([localV, remoteV]);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('E27: with one cluster the topbar keeps the static chip and its tooltip, and there is no switcher or cluster badge', async () => {
    const { container } = render(<OrbitalView onSelectVerdict={() => {}} clusters={[localC]} selection="*" onSelectCluster={() => {}} />);
    await waitFor(() => expect(container.querySelector('.ov-topbar__cluster-name')?.textContent).toBe('ovh-k3s'));
    expect(container.querySelector('.ov-topbar__cluster')?.getAttribute('title')).toBe('v1 watches a single cluster');
    expect(screen.queryByRole('button', { name: 'Cluster' })).toBeNull();
    expect(container.querySelector('.verdict-card__chip--cluster')).toBeNull();
  });

  test('the same markup without any cluster props (the pre-feature call) renders the chip', async () => {
    const { container } = render(<OrbitalView onSelectVerdict={() => {}} />);
    await waitFor(() => expect(container.querySelector('.ov-topbar__cluster-name')?.textContent).toBe('ovh-k3s'));
    expect(container.querySelector('.ov-topbar__cluster')?.getAttribute('title')).toBe('v1 watches a single cluster');
  });

  test('with several clusters the chip is replaced by the switcher and each card carries its cluster badge', async () => {
    const { container } = render(<OrbitalView onSelectVerdict={() => {}} clusters={[localC, remoteC]} selection="*" onSelectCluster={() => {}} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cluster' })).toBeDefined());
    expect(container.querySelector('.ov-topbar__cluster')).toBeNull();
    await waitFor(() => expect(container.textContent).toContain('remote finding'));
    expect(container.textContent).toContain('local finding');
    const badges = [...container.querySelectorAll('.verdict-card__chip--cluster')].map((b) => b.textContent);
    expect(badges).toContain('Thaamiru box');
  });

  test('selecting a cluster filters the verdict list: remote only, local only', async () => {
    const remote = render(<OrbitalView onSelectVerdict={() => {}} clusters={[localC, remoteC]} selection="thaamiru" onSelectCluster={() => {}} />);
    await waitFor(() => expect(remote.container.textContent).toContain('remote finding'));
    expect(remote.container.textContent).not.toContain('local finding');
    remote.unmount();
    const local = render(<OrbitalView onSelectVerdict={() => {}} clusters={[localC, remoteC]} selection="local" onSelectCluster={() => {}} />);
    await waitFor(() => expect(local.container.textContent).toContain('local finding'));
    expect(local.container.textContent).not.toContain('remote finding');
  });

  test('picking an option in the switcher reports the choice', async () => {
    const onSelectCluster = vi.fn();
    render(<OrbitalView onSelectVerdict={() => {}} clusters={[localC, remoteC]} selection="*" onSelectCluster={onSelectCluster} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cluster' }));
    fireEvent.click(screen.getByRole('option', { name: /Thaamiru box/ }));
    expect(onSelectCluster).toHaveBeenCalledWith('thaamiru');
  });
});
