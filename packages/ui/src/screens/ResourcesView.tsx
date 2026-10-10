import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Verdict } from '@orbital/core';
import { truncationNote } from '../components/NamespaceSummary.js';
import { fetchInventory, fetchScope, inventoryFailure, fetchVerdicts, type ClusterSummary, type Inventory, type PodInfo, type WatchScopeInfo } from '../api-client.js';
import { ALL_CLUSTERS, filterByCluster } from '../cluster-filter.js';
import { formatRelativeTime } from '../format-relative-time.js';
import { indexResourceIssues, resourceKey } from '../resource-issues.js';
import { severityRank, type VerdictGroup } from '../verdict-groups.js';
import { SideNav, NavTabs, type View } from '../components/SideNav.js';
import { ScanButton } from '../components/ScanButton.js';
import './resources-view.css';

type Tab = 'pods' | 'deployments' | 'services' | 'jobs';
type Load = 'loading' | 'ready' | 'error';

const REFRESH_MS = 30_000;

/** Which orbit looks at each kind of resource. A scan re-runs that orbit's investigations over the
 *  whole namespace (an investigation is not scoped to one pod), so the label names the orbit.
 *  Scheduled jobs are history, not something an orbit checks, so they have no scan. */
const SCAN_AREA: Partial<Record<Tab, { orbit: string; label: string }>> = {
  pods: { orbit: 'workloads', label: 'Scan workloads' },
  deployments: { orbit: 'workloads', label: 'Scan workloads' },
  services: { orbit: 'network', label: 'Scan network' },
};

/** Worst issue first; the badge opens that issue's newest report. */
function IssueBadge({ groups, onSelect }: { groups: VerdictGroup[] | undefined; onSelect: (id: string) => void }) {
  if (!groups || groups.length === 0) return <span className="rv-muted">none</span>;
  const worst = [...groups].sort((a, b) => severityRank(b.severity) - severityRank(a.severity))[0];
  const label = groups.length === 1 ? '1 issue' : `${groups.length} issues`;
  return (
    <button
      type="button"
      className="rv-issue mono"
      data-severity={worst.severity.toLowerCase()}
      title={worst.headline}
      aria-label={`${label}, worst ${worst.severity}: ${worst.headline}. Open it.`}
      onClick={() => onSelect(worst.latest.id)}
    >
      {label} · {worst.severity}
    </button>
  );
}

function Health({ problem, ok }: { problem?: string; ok: string }) {
  return (
    <span className={'rv-health' + (problem ? ' rv-health--bad' : ' rv-health--ok')}>
      <span className="rv-health__dot" aria-hidden="true" />
      {problem ?? ok}
    </span>
  );
}

/** A finished run of a (Cron)Job. These pods exist by design and sit around after they succeed, so
 *  they are neither "healthy pods" nor noise: they are history, shown under Scheduled jobs. */
function isCompletedRun(p: PodInfo): boolean {
  return p.ownerKind === 'Job' && p.phase === 'Succeeded';
}

interface JobSummary {
  name: string;
  runs: number;
  failed: number;
  lastRunAt?: string;
  lastResult: string;
}

/** One row per CronJob (or one-off Job), derived from the runs the cluster still keeps. */
function summariseJobs(pods: PodInfo[]): JobSummary[] {
  const byName = new Map<string, PodInfo[]>();
  for (const p of pods) {
    if (p.ownerKind !== 'Job') continue;
    const name = p.workload ?? p.name;
    byName.set(name, [...(byName.get(name) ?? []), p]);
  }
  return [...byName.entries()]
    .map(([name, runs]) => {
      const sorted = [...runs].sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
      return {
        name,
        runs: runs.length,
        failed: runs.filter((r) => r.phase === 'Failed').length,
        lastRunAt: sorted[0].startedAt,
        lastResult: sorted[0].phase,
      };
    })
    .sort((a, b) => b.failed - a.failed || a.name.localeCompare(b.name));
}

export function ResourcesView({
  onSelectVerdict,
  onNavigate,
  clusters = [],
  selection = ALL_CLUSTERS,
}: {
  onSelectVerdict: (id: string) => void;
  onNavigate?: (view: View) => void;
  /** Every cluster the server lists; with one (or none) the view is the single-cluster one. */
  clusters?: ClusterSummary[];
  /** `*` (all) reads the local cluster; a remote id reads that cluster. */
  selection?: string;
}) {
  const remote = clusters.length > 1 ? clusters.find((c) => c.id === selection && c.kind === 'remote') : undefined;
  const remoteId = remote?.id;
  const [inventory, setInventory] = useState<Inventory | undefined>();
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [load, setLoad] = useState<Load>('loading');
  const [tab, setTab] = useState<Tab>('pods');
  const [query, setQuery] = useState('');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [scope, setScope] = useState<WatchScopeInfo | undefined>();
  // undefined = the server's default (the first namespace in scope).
  const [namespace, setNamespace] = useState<string | undefined>();

  // A different cluster has different namespaces: start from its default one and its own snapshot.
  useEffect(() => {
    setNamespace(undefined);
    setInventory(undefined);
    setLoad('loading');
  }, [remoteId]);

  const refresh = useCallback(async () => {
    const [inv, vs, sc] = await Promise.all([
      remoteId ? fetchInventory(namespace, remoteId) : fetchInventory(namespace),
      fetchVerdicts().catch(() => undefined),
      remoteId ? fetchScope(remoteId) : fetchScope(),
    ]);
    // Only the viewed cluster's verdicts mark its resources (a pod of the same name elsewhere is another pod).
    if (vs) setVerdicts(filterByCluster(vs, remoteId ?? 'local'));
    setScope(sc);
    if (inv) {
      setInventory(inv);
      setLoad('ready');
    } else {
      // Keep showing the last good snapshot if we have one; only a first load becomes an error.
      setLoad((prev) => (prev === 'ready' ? 'ready' : 'error'));
    }
  }, [namespace, remoteId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const issues = useMemo(() => indexResourceIssues(verdicts), [verdicts]);

  const topBar = (
    <div className="ov-topbar">
      <div className="ov-topbar__brand">
        <span className="ov-topbar__wordmark">ORBITAL</span>
        <span className="ov-topbar__version mono">v1</span>
      </div>
      <NavTabs active="resources" onNavigate={onNavigate} />
      <div className="ov-topbar__spacer" />
      {inventory ? (
        <span className="rv-fetched mono" title={inventory.fetchedAt}>
          live from {clusters.length > 1 ? (remote?.displayName ?? clusters.find((c) => c.id === 'local')?.displayName ?? 'the cluster') : 'the cluster'} · {formatRelativeTime(inventory.fetchedAt)}
        </span>
      ) : null}
      <ScanButton key={remoteId ?? 'local'} label={remote ? `Scan ${remote.displayName}` : 'Scan all'} cluster={remoteId} onDone={() => void refresh()} />
      <button type="button" className="ov-btn" onClick={() => void refresh()}>
        Refresh
      </button>
    </div>
  );

  const shell = (children: React.ReactNode) => (
    <div className="orbital-view rv">
      {topBar}
      <div className="ov-body">
        <SideNav active="resources" onNavigate={onNavigate} />
        <main className="rv-main">{children}</main>
      </div>
    </div>
  );

  if (load === 'loading') return shell(<p className="rv-state">Reading the cluster…</p>);
  if (scope && scope.namespaces.length === 0) {
    return shell(
      <div className="rv-state" role="status">
        <p>No namespaces match the watch scope.</p>
        <p className="rv-muted">Check watch.namespaces, watch.namespaceSelector and watch.exclude in the chart values.</p>
      </div>,
    );
  }
  if (load === 'error' || !inventory) {
    return shell(
      <div className="rv-state" role="alert">
        {remote && inventoryFailure(remote.id) === 'timeout' ? (
          <>
            <p>Could not read {remote.displayName}.</p>
            <p className="rv-muted">
              The remote cluster did not answer in time. Orbital tries again on its own; if this stays, check the
              network path to it (Tailscale, firewall).
            </p>
          </>
        ) : remote?.message ? (
          <>
            <p>Could not read {remote.displayName}.</p>
            <p className="rv-muted">{remote.message}</p>
          </>
        ) : (
          <>
            <p>Could not read the cluster.</p>
            <p className="rv-muted">
              The Orbital server could not reach the Kubernetes API. Findings still work; only live resources are
              unavailable.
            </p>
          </>
        )}
        <button type="button" className="ov-btn ov-btn--primary" onClick={() => void refresh()}>
          Retry
        </button>
      </div>,
    );
  }

  const q = query.trim().toLowerCase();
  const match = (name: string) => !q || name.toLowerCase().includes(q);
  const completedRuns = inventory.pods.filter(isCompletedRun);
  // Finished job runs are history, not pods that need to be healthy: keep them out of the list
  // (unless asked for) and out of the health tiles. A FAILED run is never hidden.
  const livePods = inventory.pods.filter((p) => !isCompletedRun(p));
  const pods = (showCompleted ? inventory.pods : livePods).filter((p) => match(p.name) && (!problemsOnly || p.problem));
  const deployments = inventory.deployments.filter((d) => match(d.name) && (!problemsOnly || d.problem));
  const services = inventory.services.filter((s) => match(s.name) && (!problemsOnly || s.exposed));
  const jobSummaries = summariseJobs(inventory.pods);
  const jobs = jobSummaries.filter((j) => match(j.name) && (!problemsOnly || j.failed > 0));
  const podsRunning = livePods.filter((p) => !p.problem).length;
  const podsNeedingAttention = livePods.length - podsRunning;
  const exposed = inventory.services.filter((s) => s.exposed).length;
  const restarts = livePods.reduce((n, p) => n + p.restarts, 0);

  const tabs: Array<{ key: Tab; label: string; count: number }> = [
    { key: 'pods', label: 'Pods', count: livePods.length },
    { key: 'deployments', label: 'Deployments', count: inventory.deployments.length },
    { key: 'services', label: 'Services', count: inventory.services.length },
    { key: 'jobs', label: 'Scheduled jobs', count: jobSummaries.length },
  ];
  const wide = issues.byKindWide.get(tab);

  return shell(
    <>
      <header className="rv-header">
        <h1 className="rv-title">
          Resources <span className="rv-ns mono">ns/{inventory.namespace}</span>
        </h1>
        <p className="rv-sub">
          {scope && scope.namespaces.length > 1
            ? 'What is running in the selected watched namespace right now, read live from the cluster.'
            : 'What is running in the watched namespace right now, read live from the cluster.'}
        </p>
        {scope && scope.namespaces.length > 1 ? (
          <label className="rv-ns-select">
            Namespace
            <select
              aria-label="Namespace"
              className="rv-search"
              value={namespace ?? inventory.namespace}
              onChange={(e) => setNamespace(e.target.value)}
            >
              {scope.namespaces.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
            {scope.truncated && scope.total ? <span role="status">{truncationNote(scope.namespaces.length, scope.total)}</span> : null}
          </label>
        ) : null}
      </header>

      <section className="rv-tiles" aria-label="summary">
        <div className="rv-tile">
          <span className="rv-tile__value">
            {podsRunning}
            <span className="rv-tile__of"> / {livePods.length}</span>
          </span>
          <span className="rv-tile__label">pods healthy</span>
        </div>
        <div className={'rv-tile' + (podsNeedingAttention ? ' rv-tile--warn' : '')}>
          <span className="rv-tile__value">{podsNeedingAttention}</span>
          <span className="rv-tile__label">need attention</span>
        </div>
        <div className="rv-tile">
          <span className="rv-tile__value">{restarts}</span>
          <span className="rv-tile__label">container restarts</span>
        </div>
        <div className={'rv-tile' + (exposed ? ' rv-tile--warn' : '')}>
          <span className="rv-tile__value">{exposed}</span>
          <span className="rv-tile__label">services exposed outside the cluster</span>
        </div>
      </section>

      <div className="rv-toolbar">
        <div className="rv-tabs" role="tablist" aria-label="Resource kind">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              className={tab === t.key ? 'ov-chip ov-chip--active' : 'ov-chip'}
              onClick={() => setTab(t.key)}
            >
              {t.label} <span className="mono">{t.count}</span>
            </button>
          ))}
        </div>
        <input
          className="rv-search"
          type="search"
          placeholder={`Filter ${tab}`}
          aria-label={`Filter ${tab} by name`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="rv-check">
          <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} />
          {tab === 'services' ? 'Exposed only' : tab === 'jobs' ? 'Failed only' : 'Needs attention only'}
        </label>
        {SCAN_AREA[tab] ? (
          <ScanButton orbits={[SCAN_AREA[tab]!.orbit]} cluster={remoteId} label={SCAN_AREA[tab]!.label} onDone={() => void refresh()} />
        ) : null}
        {tab === 'pods' && completedRuns.length > 0 ? (
          <label className="rv-check">
            <input type="checkbox" checked={showCompleted} onChange={(e) => setShowCompleted(e.target.checked)} />
            Show {completedRuns.length} completed job run{completedRuns.length === 1 ? '' : 's'}
          </label>
        ) : null}
      </div>

      {wide && wide.length > 0 ? (
        <p className="rv-wide">
          Findings about all {tab} in this namespace:{' '}
          {wide.map((g) => (
            <button key={g.key} type="button" className="rv-wide__link" onClick={() => onSelectVerdict(g.latest.id)}>
              {g.headline}
            </button>
          ))}
        </p>
      ) : null}

      {tab === 'pods' ? (
        <table className="rv-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Name</th>
              <th>Workload</th>
              <th>Ready</th>
              <th>Restarts</th>
              <th>Age</th>
              <th>Findings</th>
            </tr>
          </thead>
          <tbody>
            {[...pods]
              .sort((a, b) => Number(Boolean(b.problem)) - Number(Boolean(a.problem)) || a.name.localeCompare(b.name))
              .map((p) => (
                <tr key={p.name}>
                  <td><Health problem={p.problem} ok={p.phase} /></td>
                  <td className="mono rv-name">{p.name}</td>
                  <td className="mono">{p.workload ?? '—'}</td>
                  <td className="mono">{isCompletedRun(p) ? 'done' : p.ready}</td>
                  <td className="mono">{p.restarts}</td>
                  <td className="mono">{p.startedAt ? formatRelativeTime(p.startedAt) : '—'}</td>
                  <td><IssueBadge groups={issues.byResource.get(resourceKey('pods', p.name))} onSelect={onSelectVerdict} /></td>
                </tr>
              ))}
          </tbody>
        </table>
      ) : null}

      {tab === 'deployments' ? (
        <table className="rv-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Name</th>
              <th>Replicas</th>
              <th>Image</th>
              <th>Findings</th>
            </tr>
          </thead>
          <tbody>
            {deployments.map((d) => (
              <tr key={d.name}>
                <td><Health problem={d.problem} ok="available" /></td>
                <td className="mono rv-name">{d.name}</td>
                <td className="mono">{d.ready}/{d.desired}</td>
                <td className="mono rv-image">{d.image ?? '—'}</td>
                <td><IssueBadge groups={issues.byResource.get(resourceKey('deployments', d.name))} onSelect={onSelectVerdict} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {tab === 'services' ? (
        <table className="rv-table">
          <thead>
            <tr>
              <th>Exposure</th>
              <th>Name</th>
              <th>Type</th>
              <th>Ports</th>
              <th>Findings</th>
            </tr>
          </thead>
          <tbody>
            {services.map((s) => (
              <tr key={s.name}>
                <td>
                  <Health problem={s.exposed ? 'outside the cluster' : undefined} ok="internal only" />
                </td>
                <td className="mono rv-name">{s.name}</td>
                <td className="mono">{s.type}</td>
                <td className="mono">{s.ports.join(', ') || '—'}</td>
                <td><IssueBadge groups={issues.byResource.get(resourceKey('services', s.name))} onSelect={onSelectVerdict} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {tab === 'jobs' ? (
        <table className="rv-table">
          <thead>
            <tr>
              <th>Last result</th>
              <th>Job</th>
              <th>Runs seen</th>
              <th>Failed runs</th>
              <th>Last run</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.name}>
                <td>
                  <Health problem={j.lastResult === 'Failed' ? 'Failed' : undefined} ok={j.lastResult} />
                </td>
                <td className="mono rv-name">{j.name}</td>
                <td className="mono">{j.runs}</td>
                <td className="mono">{j.failed}</td>
                <td className="mono">{j.lastRunAt ? formatRelativeTime(j.lastRunAt) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {(tab === 'pods' ? pods : tab === 'deployments' ? deployments : tab === 'services' ? services : jobs).length === 0 ? (
        <p className="rv-state rv-muted">Nothing matches.</p>
      ) : null}
    </>,
  );
}
