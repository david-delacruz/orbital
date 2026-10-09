import { useEffect, useState, type ReactNode } from 'react';
import type { Verdict, Severity } from '@orbital/core';
import { fetchVerdicts, fetchMeta, fetchScope, fetchHealth, type ApiServerHealth, type ClusterMeta, type ClusterSummary, type WatchScopeInfo } from '../api-client.js';
import { ClusterSwitcher } from '../components/ClusterSwitcher.js';
import { ALL_CLUSTERS, filterByCluster } from '../cluster-filter.js';
import {
  ALL_NAMESPACES, OPEN_VERDICT_STATUSES, matchesNamespaceFilter, summariseByNamespace,
} from '../namespace-summary.js';
import { NamespaceSummary } from '../components/NamespaceSummary.js';
import { formatRelativeTime } from '../format-relative-time.js';
import { groupVerdicts, type VerdictGroup } from '../verdict-groups.js';
import { VerifyBlock } from '../components/VerifyBlock.js';
import { ScanButton } from '../components/ScanButton.js';
import { SetupStatusPanel } from '../components/SetupStatusPanel.js';
import type { SetupStatus } from '../setup-status.js';
import { SideNav, NavTabs, type View } from '../components/SideNav.js';
import './orbital-view.css';

interface OrbitStatus {
  orbitName: string;
  status: 'has-finding' | 'clear';
  findingSummary: string;
}

/** Mirrors packages/server's OrchestratorHealth shape (verdict-store.service.ts) sent over the
 *  'orchestrator-health' SSE event. Distinct failure mode from `feedDegraded` below: this is
 *  the PIPELINE itself going stale (the orchestrator container hasn't written anything in a
 *  while), not the browser's own connection to the server. */
interface OrchestratorHealth {
  degraded: boolean;
  lastEntryAt: string | null;
  msSinceLastEntry: number | null;
  scheduleIntervalMs: number;
  /** Whether investigations are actually completing. The orchestrator can be alive and busy
   *  writing failure records (e.g. the model provider out of credit) while finding nothing. */
  investigations?: {
    failing: boolean;
    failedInWindow: number;
    lastFailureAt: string | null;
    cause: string | null;
    lastFindingAt: string | null;
  };
  /** What Orbital is doing right now; absent from an older server (the rail then says it is checking). */
  setup?: SetupStatus | null;
}

/** This session's resolved scope decision: Workloads, Network, Identity, and Posture are the
 *  four real, live orbits (see `docs/screens/orbital-view-fields.md`) -- Posture was the last
 *  unbuilt orbit, and v1.1 is now feature-complete across all 4 planned orbits. Every
 *  `orbit-status` payload -- the on-connect snapshot AND every live SSE event -- is filtered
 *  against this before it can reach a live orbit node; other orbits (e.g. `orbit:
 *  'Orchestrator'`, tagged by `packages/orchestrator/src/run.ts`'s budget-exhausted path) must
 *  never mislabel these nodes. */
const LIVE_ORBIT_NAMES = ['Workloads', 'Network', 'Identity', 'Posture'] as const;

/** Per-orbit target for the core-to-node flow-line/glow effect, keyed by orbit name -- mirrors
 *  each orbit node's own SVG position (see the `translate(...)` on each `renderLiveOrbitNode`
 *  call site below). Typed over `LIVE_ORBIT_NAMES` so a typo'd orbit name fails to compile
 *  instead of silently resolving to `undefined` at render time. */
const FLOW_TARGETS: Record<(typeof LIVE_ORBIT_NAMES)[number], { x: number; y: number; glowX: number; glowY: number }> = {
  Workloads: { x: 551, y: 238, glowX: 424, glowY: 326 },
  Network: { x: 400, y: 560, glowX: 400, glowY: 374 },
  Identity: { x: 246, y: 200, glowX: 352, glowY: 302 },
  Posture: { x: 608, y: 505, glowX: 424, glowY: 374 },
};

/** States that need no banner above the verdict list: all-clear and in-progress states, and the spend
 *  cap (which has its own banner). Every other state is shown whenever verdicts exist, because the
 *  empty-rail panel is not rendered then. */
/** One fixed, accurate headline per failing API-server check state; the server's fixed hint follows it. */
const API_ALERT_HEADLINE: Record<'unreachable' | 'unauthorized' | 'tls' | 'error', string> = {
  unreachable: 'Orbital cannot reach the Kubernetes API server.',
  unauthorized: "The Kubernetes API server rejected Orbital's credentials.",
  tls: 'Orbital cannot establish a trusted TLS connection to the Kubernetes API server.',
  error: 'The Kubernetes API server check failed.',
};

/** Investigation failure causes (packages/core failure-causes.ts) that the API banner already explains. */
const API_SERVER_FAILURE_CAUSE = /^the Kubernetes API (server is unreachable|rejected)/;

const NO_BANNER_SETUP_STATES = new Set<string>(['nothing_found', 'healthy', 'waiting_for_first_scan', 'daily_cap_reached']);

/** `orbitStatus.findingSummary` is server-derived from the top open verdict's title
 *  (`deriveOrbitStatus()` in packages/server's verdict-store.service.ts) and is unbounded --
 *  a real verdict title easily runs 50+ characters. Every live orbit-node SVG <text> that
 *  renders it has no width constraint or wrap/clip behavior of its own (SVG <text> doesn't
 *  wrap), so it must be truncated before render or it bleeds past the canvas edge into the
 *  right-rail verdicts panel.
 *
 *  This is ONE budget shared by every live orbit node, so it must be derived from the
 *  TIGHTEST (rightmost) node's own geometry, not merely whichever node was built first.
 *  Posture's node (translate(608 505)) sits further right than Workloads' (translate(551
 *  238)) and is the current tightest fit: its label starts at a further +38 x-offset
 *  (absolute x 646) inside the 800x700 viewBox, leaving 800 - 646 = 154 SVG units to the
 *  canvas's right edge; at ~6 units/char for 10px monospace, that floors to 25 chars
 *  (154 / 6 ≈ 25.6). If a future node is ever added further right than Posture, this
 *  constant must be re-derived from THAT node's own geometry instead. */
const MAX_FINDING_SUMMARY_CHARS = 25;

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? text.slice(0, maxChars - 1).trimEnd() + '…' : text;
}

function shortTime(time: string): string {
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(time);
  return m ? m[1] : time;
}

function renderWithCode(text: string): ReactNode[] {
  return text.split(/(`[^`]+`)/g).map((part, i) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
      <code key={i} className="verdict-card__code">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

/** What a quiet orbit says when its checks are not all completing (SetupStatus.orbits[].status), at most
 *  MAX_FINDING_SUMMARY_CHARS. 'ok' has no entry: it is the plain "no open findings". */
const DEGRADED_ORBIT_LABEL: Partial<Record<'pending' | 'ok' | 'partial' | 'failing' | 'paused' | 'stale', string>> = {
  failing: 'checks failing',
  partial: 'some checks failed',
  paused: 'paused',
  stale: 'no recent report',
  pending: 'waiting for first scan',
};

function clearOrbitStatus(orbitName: string): OrbitStatus {
  return { orbitName, status: 'clear', findingSummary: 'no open findings' };
}

const INITIAL_ORBIT_STATUSES: Record<string, OrbitStatus> = Object.fromEntries(
  LIVE_ORBIT_NAMES.map((name) => [name, clearOrbitStatus(name)]),
);

type LoadStatus = 'loading' | 'ready' | 'error';
type SeverityFilter = 'all' | 'high' | 'medium';

/** Counts distinct issues (not raw reports) per severity, worst first. */
function countBySeverity(groups: VerdictGroup[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const g of groups) counts.set(g.severity, (counts.get(g.severity) ?? 0) + 1);
  const order: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
  return order.filter((s) => counts.has(s)).map((s) => [s, counts.get(s)!]);
}

function matchesSeverityFilter(severity: Severity, filter: SeverityFilter): boolean {
  if (filter === 'all') return true;
  // CRITICAL belongs under High: otherwise the most severe verdicts vanish from every filter but All.
  if (filter === 'high') return severity === 'HIGH' || severity === 'CRITICAL';
  return severity === 'MEDIUM';
}

function reportsLabel(count: number): string {
  return count === 1 ? '1 report' : count + ' reports';
}

const GROUPS_PAGE_SIZE = 15;

/** Visual accent per severity -- matches the `--ob-accent-*` tokens in theme.css. */
function severityAccent(severity: Severity): 'orange' | 'amber' | 'green' | 'blue' {
  if (severity === 'CRITICAL' || severity === 'HIGH') return 'orange';
  if (severity === 'MEDIUM') return 'amber';
  return 'blue';
}

const orbitIcon = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#8fd3ff" strokeWidth="1.5">
    <circle cx="12" cy="12" r="3.2" />
    <ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(-25 12 12)" />
    <circle cx="20.4" cy="8.3" r="1.3" fill="#8fd3ff" stroke="none" />
  </svg>
);

function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span className="verdict-card__severity-badge mono" data-severity={severity.toLowerCase()}>
      {severity}
    </span>
  );
}

/** What the issue is about, as chips: which orbit found it and where it lives. Only fields the
 *  verdict actually carries are shown -- nothing is inferred from the title. The pod chip is
 *  dropped when reports were folded by text similarity (the representative's pod would read as if
 *  the whole group were about it) but kept for fingerprinted groups, where every member is about
 *  the same workload by construction. */
function AssetChips({ group, clusterLabel }: { group: VerdictGroup; clusterLabel?: string }) {
  const asset = group.latest.affectedAsset;
  return (
    <span className="verdict-card__chips">
      {clusterLabel ? <span className="verdict-card__chip verdict-card__chip--cluster mono">{clusterLabel}</span> : null}
      <span className="verdict-card__chip mono" title={group.orbits.length > 1 ? `Reported by ${group.orbits.join(', ')}` : undefined}>
        {group.orbits.length > 1 ? group.orbits.join(' + ') : group.orbit}
      </span>
      {asset.namespace ? <span className="verdict-card__chip mono">ns/{asset.namespace}</span> : null}
      {asset.pod && (group.count === 1 || group.fingerprinted) ? <span className="verdict-card__chip mono">{asset.pod}</span> : null}
    </span>
  );
}

function CopyIdButton({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="verdict-card__id-btn mono"
      aria-label={`Copy verdict ID ${id}`}
      title={id}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(id).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => undefined,
        );
      }}
    >
      {copied ? 'Copied' : 'Copy ID'}
    </button>
  );
}

/** Repeats are folded into one card, so the folded reports stay one click away. */
function ReportList({ group, onSelect }: { group: VerdictGroup; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  if (group.count < 2) return null;
  return (
    <div className="verdict-card__reports">
      <button
        type="button"
        className="verdict-card__reports-toggle mono"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        {reportsLabel(group.count)} · {open ? 'hide' : 'show'}
      </button>
      {open ? (
        <ul className="verdict-card__reports-list">
          {group.members.map((m) => (
            <li key={m.id}>
              <button type="button" className="verdict-card__report-link" onClick={() => onSelect(m.id)}>
                <span className="verdict-card__report-title">{m.title}</span>
                <span className="verdict-card__report-meta mono">
                  {m.severity} · {formatRelativeTime(m.issuedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function OrbitalView({
  onSelectVerdict,
  onNavigate,
  clusters = [],
  selection = ALL_CLUSTERS,
  onSelectCluster,
}: {
  onSelectVerdict: (id: string) => void;
  onNavigate?: (view: View) => void;
  /** Every cluster the server lists. With one (or none) the screen is exactly the single-cluster one. */
  clusters?: ClusterSummary[];
  selection?: string;
  onSelectCluster?: (selection: string) => void;
}) {
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [orbitStatuses, setOrbitStatuses] = useState<Record<string, OrbitStatus>>(INITIAL_ORBIT_STATUSES);
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');
  const [feedDegraded, setFeedDegraded] = useState(false);
  const [orchestratorHealth, setOrchestratorHealth] = useState<OrchestratorHealth | null>(null);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [retryToken, setRetryToken] = useState(0);
  const [meta, setMeta] = useState<ClusterMeta>({});
  const [orbitMapOpen, setOrbitMapOpen] = useState(false);
  const [visibleGroups, setVisibleGroups] = useState(GROUPS_PAGE_SIZE);
  const [scope, setScope] = useState<WatchScopeInfo | undefined>();
  const [nsFilter, setNsFilter] = useState(ALL_NAMESPACES);
  const [apiServer, setApiServer] = useState<ApiServerHealth | undefined>();

  useEffect(() => {
    let cancelled = false;
    fetchMeta().then((m) => {
      if (!cancelled) setMeta(m);
    });
    fetchScope().then((s) => {
      if (!cancelled) setScope(s);
    });
    // In-pod reachability of the Kubernetes API (ADR 0012 D3): once on load, then every 60 s.
    const loadApiServer = () =>
      fetchHealth().then((h) => {
        if (!cancelled) setApiServer(h?.apiServer);
      });
    void loadApiServer();
    const apiTimer = setInterval(() => void loadApiServer(), 60_000);

    const loadVerdicts = () =>
      fetchVerdicts()
        .then((v) => {
          if (cancelled) return;
          setVerdicts(v);
          setLoadStatus('ready');
        })
        .catch((err) => {
          console.error('failed to load verdicts', err);
          if (!cancelled) setLoadStatus('error');
        });

    // Fast first paint.
    loadVerdicts();

    const source = new EventSource('/events');

    source.addEventListener('open', () => {
      setFeedDegraded(false);
      // Correctness backstop: guarantees a REST read no-earlier-than SSE subscription
      // registration, so a verdict appended in the gap between mount and connection is
      // never silently dropped. Replaces (not merges into) verdicts state.
      loadVerdicts();
    });

    source.addEventListener('orbit-status', (e) => {
      const status: OrbitStatus = JSON.parse((e as MessageEvent).data);
      if (!LIVE_ORBIT_NAMES.includes(status.orbitName as (typeof LIVE_ORBIT_NAMES)[number])) return;
      setOrbitStatuses((prev) => ({ ...prev, [status.orbitName]: status }));
    });

    source.addEventListener('verdict', (e) => {
      const verdict: Verdict = JSON.parse((e as MessageEvent).data);
      setVerdicts((prev) => [verdict, ...prev.filter((v) => v.id !== verdict.id)]);
    });

    source.addEventListener('orchestrator-health', (e) => {
      const health: OrchestratorHealth = JSON.parse((e as MessageEvent).data);
      setOrchestratorHealth(health);
    });

    source.addEventListener('error', () => {
      // A CLOSED connection means the browser gave up reconnecting -- a real outage.
      // CONNECTING means the browser is auto-retrying a transient blip: degrade, don't
      // fall back to looking like a healthy, verdict-free cluster.
      if (source.readyState === EventSource.CLOSED) {
        setLoadStatus('error');
      } else {
        setFeedDegraded(true);
      }
    });

    return () => {
      cancelled = true;
      clearInterval(apiTimer);
      source.close();
    };
    // retryToken is a deliberate re-run trigger: clicking Retry closes the stale SSE
    // connection and re-establishes both the fetch and the subscription from scratch.
  }, [retryToken]);

  const retry = () => {
    setLoadStatus('loading');
    setRetryToken((t) => t + 1);
  };

  /** Renders one live orbit node (Workloads or Network) at the given SVG position. `status` is
   *  an explicit parameter -- not read implicitly from the `orbitStatuses` map -- so this helper
   *  stays testable in isolation and its data flow stays visible at each call site. */
  function renderLiveOrbitNode(
    orbitName: string,
    transform: string,
    status: OrbitStatus,
    clickableVerdict: Verdict | undefined,
  ) {
    const nodeHasFinding = status.status === 'has-finding';
    // With no finding, an orbit that is not completing its checks must not look healthy: green means "ran, found
    // nothing". Amber says what is wrong instead (the orbit status comes from the server's setup panel).
    const orbitHealth = orchestratorHealth?.setup?.orbits?.find((o) => o.orbit === orbitName)?.status;
    const degradedLabel = nodeHasFinding || !orbitHealth ? undefined : DEGRADED_ORBIT_LABEL[orbitHealth];
    const accent = nodeHasFinding ? '#ff8a5b' : degradedLabel ? '#e8c96a' : '#5ee3a1';
    return (
      <g
        key={orbitName}
        transform={transform}
        onClick={clickableVerdict ? () => onSelectVerdict(clickableVerdict.id) : undefined}
        className={
          (nodeHasFinding ? 'ov-orbit-node ov-orbit-node--finding' : 'ov-orbit-node ov-orbit-node--clear') +
          (clickableVerdict ? ' ov-orbit-node--clickable' : '')
        }
        role={clickableVerdict ? 'button' : undefined}
        tabIndex={clickableVerdict ? 0 : undefined}
        onKeyDown={
          clickableVerdict
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectVerdict(clickableVerdict.id);
                }
              }
            : undefined
        }
        aria-label={clickableVerdict ? `Open the top ${status.orbitName} verdict` : undefined}
      >
        <circle r="44" fill="transparent" />
        {nodeHasFinding && <circle className="halo" r="26" fill="none" stroke="#ff8a5b" strokeWidth="1" />}
        <circle r="26" fill="#0e1424" stroke={accent} strokeWidth="1.5" />
        <svg
          x="-11"
          y="-11"
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke={accent}
          strokeWidth="1.7"
        >
          <path d="M4 7l8-4 8 4v10l-8 4-8-4z" />
          <path d="M4 7l8 4 8-4M12 11v10" />
        </svg>
        <text x="38" y="-24" fontFamily="Space Grotesk, Arial, sans-serif" fontSize="14" fontWeight="500" fill="#eef2f8">
          {status.orbitName}
        </text>
        <text x="38" y="-8" fontFamily="IBM Plex Mono, Menlo, monospace" fontSize="10" fill={accent}>
          {truncate(degradedLabel ?? status.findingSummary, MAX_FINDING_SUMMARY_CHARS)}
        </text>
      </g>
    );
  }

  // The namespace filter and summary only exist when the watch scope has several namespaces.
  const multiNamespace = (scope?.namespaces.length ?? 0) > 1;
  // The switcher only exists with several clusters; the orbit rings stay aggregated (the server computes them from
  // the local cluster's records), the verdict list and namespace rows follow the selection.
  const multiCluster = clusters.length > 1;
  const localConfigError = clusters.find((c) => c.id === 'local')?.configError;
  const clusterNames = new Map(clusters.map((c) => [c.id, c.displayName]));
  const selectedRemote = multiCluster ? clusters.find((c) => c.id === selection && c.kind === 'remote') : undefined;
  const shownVerdicts = multiCluster ? filterByCluster(verdicts, selection) : verdicts;
  const clusterLabelOf = (v: Verdict): string | undefined => (multiCluster ? clusterNames.get(v.cluster ?? 'local') ?? v.cluster ?? 'local' : undefined);
  const nsRows = multiNamespace ? summariseByNamespace(filterByCluster(verdicts, 'local'), scope!.namespaces) : [];
  const allOpenCount = shownVerdicts.filter((v) => OPEN_VERDICT_STATUSES.has(v.status)).length;
  const openVerdicts = shownVerdicts.filter(
    (v) => OPEN_VERDICT_STATUSES.has(v.status) && (!multiNamespace || matchesNamespaceFilter(v, nsFilter)),
  );
  const namespaceControls = multiNamespace ? (
    <NamespaceSummary rows={nsRows} selected={nsFilter} onSelect={setNsFilter} truncatedTotal={scope?.truncated ? scope.total : undefined} />
  ) : null;
  const openGroups = groupVerdicts(openVerdicts);
  const hasFinding = Object.values(orbitStatuses).some((s) => s.status === 'has-finding');

  const nodeLabel = meta.nodes ? meta.nodes + (meta.nodes === 1 ? ' node' : ' nodes') : undefined;
  const clusterDetails = [meta.flavour, nodeLabel].filter(Boolean).join(' · ');
  const clusterLabel = meta.clusterName || clusterDetails;

  const setupState = orchestratorHealth?.setup?.state;
  const apiAlert = apiServer && ['unreachable', 'unauthorized', 'tls', 'error'].includes(apiServer.state) ? apiServer : undefined;
  const investigationsCause = orchestratorHealth?.investigations?.cause;
  const investigationsBannerRedundant = !!apiAlert && !!investigationsCause && API_SERVER_FAILURE_CAUSE.test(investigationsCause);

  const topBar = (
    <div className="ov-topbar">
      <div className="ov-topbar__brand">
        {orbitIcon}
        <span className="ov-topbar__wordmark">ORBITAL</span>
        <span className="ov-topbar__version mono">v1</span>
      </div>
      {multiCluster ? (
        <ClusterSwitcher clusters={clusters} selection={selection} onSelect={(next) => onSelectCluster?.(next)} />
      ) : clusterLabel ? (
        <div className="ov-topbar__cluster mono" title="v1 watches a single cluster">
          <span className="ov-topbar__cluster-name">{meta.clusterName}</span>
          <span className="ov-topbar__cluster-meta">
            {meta.clusterName && clusterDetails ? '· ' : ''}
            {clusterDetails}
          </span>
        </div>
      ) : null}
      {renderStatusIndicator()}
      <NavTabs active="overview" onNavigate={onNavigate} />
      <div className="ov-topbar__spacer" />
      {loadStatus === 'ready' && (
        selectedRemote ? (
          <ScanButton key={selectedRemote.id} label={`Scan ${selectedRemote.displayName}`} cluster={selectedRemote.id} />
        ) : (
          <ScanButton label="Scan all" />
        )
      )}
      {loadStatus === 'ready' && (
        <div className="ov-topbar__counters mono">
          <span className="ov-topbar__verdict-count">{openGroups.length}</span>{' '}
          open {openGroups.length === 1 ? 'issue' : 'issues'}
          <span className="ov-topbar__report-count"> · {reportsLabel(openVerdicts.length)}</span>
        </div>
      )}
      <div className="ov-topbar__nav-icons">
        <span className="ov-topbar__icon-btn" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#7f8ba0" strokeWidth="1.6">
            <path d="M4 6h16M4 12h16M4 18h10" />
          </svg>
        </span>
        <span className="ov-topbar__icon-btn" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#7f8ba0" strokeWidth="1.6">
            <circle cx="12" cy="8" r="4" />
            <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
          </svg>
        </span>
      </div>
    </div>
  );

  function renderStatusIndicator() {
    if (loadStatus === 'loading') {
      return <div className="ov-topbar__status ov-topbar__status--loading skel" />;
    }
    if (loadStatus === 'error') {
      return (
        <div className="ov-topbar__status ov-topbar__status--error">
          <span className="ov-status-dot ov-status-dot--error" />
          No connection to the Orbital server
        </div>
      );
    }
    if (orchestratorHealth?.degraded) {
      return (
        <div className="ov-topbar__status ov-topbar__status--stale">
          <span className="ov-status-dot ov-status-dot--amber blink" />
          Orchestrator stale
          {orchestratorHealth.lastEntryAt
            ? ` · last report ${formatRelativeTime(orchestratorHealth.lastEntryAt)}`
            : ''}
        </div>
      );
    }
    if (orchestratorHealth?.investigations?.failing) {
      return (
        <div className="ov-topbar__status ov-topbar__status--error">
          <span className="ov-status-dot ov-status-dot--error blink" />
          Investigations failing · no new findings
        </div>
      );
    }
    if (orchestratorHealth?.setup?.state === 'daily_cap_reached') {
      return (
        <div className="ov-topbar__status ov-topbar__status--stale">
          <span className="ov-status-dot ov-status-dot--amber" />
          Paused · spend cap reached until 00:00 UTC
        </div>
      );
    }
    if (orchestratorHealth?.setup?.state === 'waiting_for_first_scan') {
      return (
        <div className="ov-topbar__status ov-topbar__status--stale">
          <span className="ov-status-dot ov-status-dot--amber blink" />
          Starting · first scan in progress
        </div>
      );
    }
    if (feedDegraded) {
      return (
        <div className="ov-topbar__status ov-topbar__status--reconnect">
          <span className="ov-status-dot ov-status-dot--amber blink" />
          Feed reconnecting
        </div>
      );
    }
    return (
      <div className="ov-topbar__status ov-topbar__status--live">
        <span className="ov-status-dot ov-status-dot--green blink" />
        Shield active · {Object.keys(orbitStatuses).length} orbit(s) watching
      </div>
    );
  }

  const sideNav = <SideNav active="overview" onNavigate={onNavigate} />;

  if (loadStatus === 'error') {
    return (
      <div className="orbital-view orbital-view--error">
        {topBar}
        <div className="ov-body">
          {sideNav}
          <div className="ov-canvas ov-canvas--error">
            <svg className="drift" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#ff8a5b" strokeWidth="1.4">
              <circle cx="12" cy="12" r="3.2" />
              <ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(-25 12 12)" strokeDasharray="3 4" />
              <path d="M3 21L21 3" />
            </svg>
            <p role="alert" className="orbital-view__error-banner ov-canvas__error-title">
              Orbital server unreachable
            </p>
            <p className="ov-canvas__error-detail">
              Orbits are read-only and keep observing the cluster; nothing has stopped, but no
              findings can be shown until the connection returns.
            </p>
            <button className="ov-btn ov-btn--primary" onClick={retry}>
              Retry
            </button>
          </div>
          <div className="ov-rail ov-rail--error">
            <div className="ov-rail__header">
              <span className="ov-rail__title">VERDICTS</span>
              <span className="ov-pill ov-pill--orange mono">unavailable</span>
            </div>
            <p className="ov-rail__error-note">
              The verdict list could not be loaded from the Orbital server.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (loadStatus === 'loading') {
    return (
      <div className="orbital-view orbital-view--loading">
        {topBar}
        <div className="ov-body">
          {sideNav}
          <div className="ov-canvas ov-canvas--loading">
            <svg viewBox="0 0 800 700" width="100%" height="100%" className="ov-canvas__svg">
              <ellipse cx="400" cy="350" rx="150" ry="150" fill="none" stroke="#141b2b" strokeWidth="1" />
              <ellipse cx="400" cy="350" rx="205" ry="205" fill="none" stroke="#141b2b" strokeWidth="1" strokeDasharray="2 6" />
              <ellipse cx="400" cy="350" rx="260" ry="260" fill="none" stroke="#141b2b" strokeWidth="1" />
              <ellipse cx="400" cy="350" rx="315" ry="315" fill="none" stroke="#141b2b" strokeWidth="1" strokeDasharray="2 6" />
              <circle className="skel" cx="400" cy="350" r="112" fill="#0b1020" stroke="#1a2130" strokeWidth="1" />
              <g className="sweep">
                <line x1="400" y1="350" x2="400" y2="35" stroke="#8fd3ff" strokeWidth="1" opacity="0.5" />
              </g>
            </svg>
            <p>Loading cluster state…</p>
          </div>
          <div className="ov-rail ov-rail--loading">
            <div className="ov-rail__header">
              <span className="ov-rail__title">VERDICTS</span>
              <div className="skel ov-rail__skel-pill" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const groups = openGroups.filter((g) => matchesSeverityFilter(g.severity, severityFilter));
  const [expandedGroup, ...collapsedGroups] = groups;
  const expandedVerdict = expandedGroup?.latest;
  const shownCollapsedGroups = collapsedGroups.slice(0, visibleGroups);
  const hiddenGroupCount = collapsedGroups.length - shownCollapsedGroups.length;
  const filterOptions: Array<{ key: SeverityFilter; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'high', label: 'High' },
    { key: 'medium', label: 'Medium' },
  ];
  const orbitsWithFindings = LIVE_ORBIT_NAMES.filter((n) => orbitStatuses[n].status === 'has-finding').length;

  /** The first open verdict whose timeline touches the given orbit -- each live orbit node
   *  navigates only to a verdict that actually concerns it, scoped per node. */
  function clickableVerdictFor(orbitName: string): Verdict | undefined {
    return groups.find((g) => g.members.some((v) => v.timeline.some((t) => t.orbit === orbitName)))?.latest;
  }

  return (
    <div className="orbital-view">
      {topBar}
      {feedDegraded && (
        <p role="status" className="orbital-view__feed-degraded-banner ov-banner ov-banner--amber">
          Live feed degraded — reconnecting…
        </p>
      )}
      {orchestratorHealth?.investigations?.failing && !investigationsBannerRedundant && (
        <p role="alert" className="orbital-view__investigations-failing-banner ov-banner ov-banner--amber">
          <strong>Orbital is not investigating.</strong>{' '}
          {orchestratorHealth.investigations.cause
            ? `Cause: ${orchestratorHealth.investigations.cause}.`
            : 'The cause was not recognised: check the orchestrator logs.'}{' '}
          {orchestratorHealth.investigations.lastFindingAt
            ? `The last real finding was ${formatRelativeTime(orchestratorHealth.investigations.lastFindingAt)}, so the issues below may be out of date.`
            : 'No real finding has been recorded yet.'}
        </p>
      )}
      {openVerdicts.length > 0 && orchestratorHealth?.setup?.state === 'daily_cap_reached' && (
        <p role="alert" className="orbital-view__spend-cap-banner ov-banner ov-banner--amber">
          Spend cap reached. Investigations are paused until 00:00 UTC; the findings below may be out of date.
        </p>
      )}
      {apiAlert && (
        <p role="alert" className="orbital-view__api-server-banner ov-banner ov-banner--amber" data-api-server-state={apiAlert.state}>
          {API_ALERT_HEADLINE[apiAlert.state as keyof typeof API_ALERT_HEADLINE]} {apiAlert.hint}
        </p>
      )}
      {openVerdicts.length > 0 && setupState && !NO_BANNER_SETUP_STATES.has(setupState) && !(apiAlert && setupState === 'kube_api_unreachable') && orchestratorHealth?.setup && (
        <p role="alert" className="orbital-view__setup-banner ov-banner ov-banner--amber" data-setup-state={setupState}>
          <strong>{orchestratorHealth.setup.headline}.</strong>{' '}
          {orchestratorHealth.setup.detail ? `${orchestratorHealth.setup.detail} ` : ''}
          {orchestratorHealth.investigations?.cause ? `Cause: ${orchestratorHealth.investigations.cause}. ` : ''}
          The findings below may be out of date.
        </p>
      )}
      {localConfigError && (
        <p role="alert" className="orbital-view__cluster-config-banner ov-banner ov-banner--amber">
          <strong>Remote clusters are not loaded.</strong> {localConfigError}
        </p>
      )}
      {orchestratorHealth?.degraded && (
        <p role="alert" className="orbital-view__orchestrator-stale-banner ov-banner ov-banner--amber">
          {orchestratorHealth.lastEntryAt
            ? `Orchestrator hasn't reported in ${formatRelativeTime(orchestratorHealth.lastEntryAt)} — investigate.`
            : "Orchestrator hasn't reported yet — investigate."}
        </p>
      )}
      <div className="ov-body">
        {sideNav}
        <button
          className="ov-orbit-toggle"
          aria-expanded={orbitMapOpen}
          aria-controls="ov-orbit-map"
          onClick={() => setOrbitMapOpen((o) => !o)}
        >
          <span>Orbit map</span>
          <span className="mono ov-orbit-toggle__summary">
            {orbitsWithFindings} of {LIVE_ORBIT_NAMES.length} orbits with findings · {orbitMapOpen ? 'hide' : 'show'}
          </span>
        </button>
        <div id="ov-orbit-map" className={orbitMapOpen ? 'ov-canvas' : 'ov-canvas ov-canvas--collapsed'}>
          <svg viewBox="0 0 800 700" width="100%" height="100%" className="ov-canvas__svg">
            <defs>
              <radialGradient id="ov-core" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#1c2a45" />
                <stop offset="100%" stopColor="#0b1020" />
              </radialGradient>
              <filter id="ov-glow">
                <feGaussianBlur stdDeviation="3" result="b" />
                <feMerge>
                  <feMergeNode in="b" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            <g className="ring1">
              <ellipse cx="400" cy="350" rx="150" ry="150" fill="none" stroke="#223049" strokeWidth="1" />
            </g>
            <g className="ring2">
              <ellipse cx="400" cy="350" rx="205" ry="205" fill="none" stroke="#223049" strokeWidth="1" strokeDasharray="2 6" />
            </g>
            <g className="ring3">
              <ellipse cx="400" cy="350" rx="260" ry="260" fill="none" stroke="#223049" strokeWidth="1" />
            </g>
            <g className="ring4">
              <ellipse cx="400" cy="350" rx="315" ry="315" fill="none" stroke="#223049" strokeWidth="1" strokeDasharray="2 6" />
            </g>

            {/* Core */}
            <circle cx="400" cy="350" r="112" fill="url(#ov-core)" stroke="#2a3a5c" strokeWidth="1" />
            <g fill="#2f4066">
              <rect x="352" y="302" width="18" height="18" rx="3" />
              <rect x="376" y="302" width="18" height="18" rx="3" />
              <rect x="400" y="302" width="18" height="18" rx="3" />
              <rect x="424" y="302" width="18" height="18" rx="3" />
              <rect x="352" y="326" width="18" height="18" rx="3" />
              <rect x="376" y="326" width="18" height="18" rx="3" />
              <rect x="400" y="326" width="18" height="18" rx="3" />
              <rect x="352" y="350" width="18" height="18" rx="3" />
              <rect x="376" y="350" width="18" height="18" rx="3" />
              <rect x="400" y="350" width="18" height="18" rx="3" />
              <rect x="424" y="350" width="18" height="18" rx="3" />
              <rect x="352" y="374" width="18" height="18" rx="3" />
              <rect x="376" y="374" width="18" height="18" rx="3" />
              <rect x="400" y="374" width="18" height="18" rx="3" />
              <rect x="424" y="374" width="18" height="18" rx="3" />
            </g>
            {LIVE_ORBIT_NAMES.map(
              (name) =>
                orbitStatuses[name].status === 'has-finding' && (
                  <g key={name}>
                    <line
                      className="flow"
                      x1="430"
                      y1="322"
                      x2={FLOW_TARGETS[name].x}
                      y2={FLOW_TARGETS[name].y}
                      stroke="#ff8a5b"
                      strokeWidth="1.2"
                      opacity="0.9"
                    />
                    <rect
                      x={FLOW_TARGETS[name].glowX}
                      y={FLOW_TARGETS[name].glowY}
                      width="18"
                      height="18"
                      rx="3"
                      fill="#ff8a5b"
                      filter="url(#ov-glow)"
                      className="blink"
                    />
                  </g>
                ),
            )}
            <text x="400" y="418" textAnchor="middle" fontFamily="IBM Plex Mono, Menlo, monospace" fontSize="11" fill="#7f8ba0">
              {meta.clusterName}
            </text>

            {/* Live orbit nodes: Workloads and Network are both real in v1.1. Each node is
                clickable only when there's a real open verdict touching that orbit to navigate
                to -- role/cursor/handler all agree on that, independent of the has-finding/clear
                visual variant (an orbit's status can lag the verdict list). */}
            {renderLiveOrbitNode(
              'Workloads',
              'translate(551 238)',
              orbitStatuses['Workloads'],
              clickableVerdictFor('Workloads'),
            )}
            {renderLiveOrbitNode(
              'Network',
              'translate(400 560)',
              orbitStatuses['Network'],
              clickableVerdictFor('Network'),
            )}
            {renderLiveOrbitNode(
              'Identity',
              'translate(246 200)',
              orbitStatuses['Identity'],
              clickableVerdictFor('Identity'),
            )}
            {renderLiveOrbitNode(
              'Posture',
              'translate(608 505)',
              orbitStatuses['Posture'],
              clickableVerdictFor('Posture'),
            )}

            {/* Orchestrator badge */}
            {orchestratorHealth?.degraded ? (
              <g transform="translate(150 610)" className="ov-orch-badge ov-orch-badge--stale">
                <rect x="0" y="0" width="240" height="46" rx="6" fill="#1c1608" stroke="#3a2f14" />
                <circle cx="20" cy="23" r="5" fill="#e8c96a" className="blink" />
                <text x="36" y="20" fontFamily="Space Grotesk, Arial, sans-serif" fontSize="12" fontWeight="500" fill="#f7ecc9">
                  Orchestrator stale
                </text>
                <text x="36" y="35" fontFamily="IBM Plex Mono, Menlo, monospace" fontSize="10" fill="#a89464">
                  {orchestratorHealth.lastEntryAt
                    ? `no report in ${formatRelativeTime(orchestratorHealth.lastEntryAt)} · investigate`
                    : 'no report yet · investigate'}
                </text>
              </g>
            ) : hasFinding ? (
              <g transform="translate(150 610)" className="ov-orch-badge ov-orch-badge--live">
                <rect x="0" y="0" width="240" height="46" rx="6" fill="#0e1424" stroke="#222b3d" />
                <circle cx="20" cy="23" r="5" fill="#8fd3ff" filter="url(#ov-glow)" className="blink" />
                <text x="36" y="20" fontFamily="Space Grotesk, Arial, sans-serif" fontSize="12" fontWeight="500" fill="#eef2f8">
                  Orchestrator
                </text>
                <text x="36" y="35" fontFamily="IBM Plex Mono, Menlo, monospace" fontSize="10" fill="#7f8ba0">
                  correlating {openGroups.length} issue{openGroups.length === 1 ? '' : 's'}
                </text>
              </g>
            ) : (
              <g transform="translate(150 610)" className="ov-orch-badge ov-orch-badge--idle">
                <rect x="0" y="0" width="240" height="46" rx="6" fill="#0e1424" stroke="#222b3d" />
                <circle cx="20" cy="23" r="5" fill="#5ee3a1" />
                <text x="36" y="20" fontFamily="Space Grotesk, Arial, sans-serif" fontSize="12" fontWeight="500" fill="#eef2f8">
                  Orchestrator
                </text>
                <text x="36" y="35" fontFamily="IBM Plex Mono, Menlo, monospace" fontSize="10" fill="#7f8ba0">
                  idle · nothing to correlate
                </text>
              </g>
            )}
          </svg>
        </div>

        <div className="ov-rail">
          {openVerdicts.length === 0 ? (
            <div className="verdicts-panel verdicts-panel--empty">
              <div className="ov-rail__header">
                <span className="ov-rail__title">VERDICTS</span>
                <span className="ov-pill ov-pill--green mono">0 open</span>
              </div>
              {namespaceControls}
              {allOpenCount > 0 && nsFilter !== ALL_NAMESPACES ? (
                <p className="ov-rail__no-filter-matches">No open findings in namespace {nsFilter}.</p>
              ) : (
                <SetupStatusPanel status={orchestratorHealth?.setup ?? null} />
              )}
            </div>
          ) : (
            <div className="verdicts-panel">
              <div className="ov-rail__header">
                <span className="ov-rail__title">VERDICTS</span>
                {countBySeverity(openGroups).map(([severity, count]) => (
                  <span key={severity} className={`ov-pill mono ov-pill--${severityAccent(severity as Severity)}`}>
                    {count} {severity.toLowerCase()}
                  </span>
                ))}
              </div>
              {namespaceControls}
              <div className="ov-rail__filters" role="group" aria-label="Filter verdicts by severity">
                {filterOptions.map(({ key, label }) => (
                  <button
                    key={key}
                    className={severityFilter === key ? 'ov-chip ov-chip--active' : 'ov-chip'}
                    aria-pressed={severityFilter === key}
                    onClick={() => setSeverityFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="verdicts-panel__list">
                {groups.length === 0 && (
                  <p className="ov-rail__no-filter-matches">No {severityFilter} findings right now.</p>
                )}
                {expandedVerdict && (
                  <article className="verdict-card verdict-card--expanded rise">
                    <div className="verdict-card__meta-row">
                      <SeverityBadge severity={expandedGroup.severity} />
                      <span className="verdict-card__confidence mono">confidence {expandedVerdict.confidence}</span>
                      <span className="verdict-card__issued-at mono">{formatRelativeTime(expandedVerdict.issuedAt)}</span>
                    </div>
                    <div className="verdict-card__title">{expandedGroup.headline}</div>
                    {expandedGroup.hasFamily ? (
                      <div className="verdict-card__subtitle">{expandedVerdict.title}</div>
                    ) : null}
                    <div className="verdict-card__source-row">
                      <AssetChips group={expandedGroup} clusterLabel={clusterLabelOf(expandedGroup.latest)} />
                      <CopyIdButton id={expandedVerdict.id} />
                    </div>
                    <ReportList group={expandedGroup} onSelect={onSelectVerdict} />

                    <div className="verdict-card__section-label">TIMELINE</div>
                    <div className="verdict-card__timeline">
                      {expandedVerdict.timeline.map((t, i) => (
                        <div key={i} className="verdict-card__timeline-row">
                          <span className="verdict-card__timeline-time mono" title={t.time}>
                            {shortTime(t.time)}
                          </span>
                          <span className="verdict-card__timeline-text">
                            <span className="verdict-card__timeline-orbit mono">{t.orbit}</span>
                            {t.summary}
                          </span>
                        </div>
                      ))}
                    </div>

                    {expandedVerdict.checked.length > 0 && (
                      <>
                        <div className="verdict-card__section-label">CHECKED AND RULED OUT</div>
                        <ul className="verdict-card__checked">
                          {expandedVerdict.checked.map((c, i) => (
                            <li key={i}>
                              <span className="verdict-card__checked-claim">{c.claim}</span>
                              <span className="verdict-card__checked-reason">{c.reason.replace(/\.+$/, '')}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}

                    <VerifyBlock verdict={expandedVerdict} />

                    <div className="verdict-card__section-label">RECOMMENDATION</div>
                    <div className="verdict-card__recommendation">{renderWithCode(expandedVerdict.recommendation.action)}</div>
                    <div className="verdict-card__badges">
                      <span
                        className={`ov-badge mono ov-badge--reversibility-${expandedVerdict.recommendation.reversibility}`}
                      >
                        {expandedVerdict.recommendation.reversibility.replace(/_/g, ' ')}
                      </span>
                      {expandedVerdict.recommendation.suggestedManifests.length > 0 && (
                        <span className="ov-badge mono ov-badge--outline">
                          {expandedVerdict.recommendation.suggestedManifests.length} manifest
                          {expandedVerdict.recommendation.suggestedManifests.length === 1 ? '' : 's'} attached
                        </span>
                      )}
                    </div>

                    <button
                      className="ov-btn ov-btn--primary verdict-card__open-btn"
                      onClick={() => onSelectVerdict(expandedVerdict.id)}
                    >
                      Open verdict
                    </button>
                  </article>
                )}

                {shownCollapsedGroups.map((group) => (
                  <div key={group.key} className="verdict-card verdict-card--collapsed">
                    <button
                      type="button"
                      className="verdict-card__collapsed-main"
                      onClick={() => onSelectVerdict(group.latest.id)}
                    >
                      <span className="verdict-card__meta-row">
                        <SeverityBadge severity={group.severity} />
                        <span className="verdict-card__issued-at mono">{formatRelativeTime(group.latest.issuedAt)}</span>
                      </span>
                      <span className="verdict-card__title">{group.headline}</span>
                      {group.hasFamily ? <span className="verdict-card__subtitle">{group.latest.title}</span> : null}
                      <AssetChips group={group} clusterLabel={clusterLabelOf(group.latest)} />
                    </button>
                    <ReportList group={group} onSelect={onSelectVerdict} />
                  </div>
                ))}
                {hiddenGroupCount > 0 ? (
                  <button className="ov-btn verdict-card__more" onClick={() => setVisibleGroups((n) => n + GROUPS_PAGE_SIZE)}>
                    Show {Math.min(hiddenGroupCount, GROUPS_PAGE_SIZE)} more ({hiddenGroupCount} hidden)
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
