import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Verdict } from '@orbital/core';
import { fetchInventory, fetchVerdicts, type Inventory } from '../api-client.js';
import { formatRelativeTime } from '../format-relative-time.js';
import { indexResourceIssues, resourceKey } from '../resource-issues.js';
import { severityRank, type VerdictGroup } from '../verdict-groups.js';
import { SideNav, NavTabs, type View } from '../components/SideNav.js';
import './resources-view.css';

type Tab = 'pods' | 'deployments' | 'services';
type Load = 'loading' | 'ready' | 'error';

const REFRESH_MS = 30_000;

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

export function ResourcesView({
  onSelectVerdict,
  onNavigate,
}: {
  onSelectVerdict: (id: string) => void;
  onNavigate?: (view: View) => void;
}) {
  const [inventory, setInventory] = useState<Inventory | undefined>();
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [load, setLoad] = useState<Load>('loading');
  const [tab, setTab] = useState<Tab>('pods');
  const [query, setQuery] = useState('');
  const [problemsOnly, setProblemsOnly] = useState(false);

  const refresh = useCallback(async () => {
    const [inv, vs] = await Promise.all([fetchInventory(), fetchVerdicts().catch(() => undefined)]);
    if (vs) setVerdicts(vs);
    if (inv) {
      setInventory(inv);
      setLoad('ready');
    } else {
      // Keep showing the last good snapshot if we have one; only a first load becomes an error.
      setLoad((prev) => (prev === 'ready' ? 'ready' : 'error'));
    }
  }, []);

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
          live from the cluster · {formatRelativeTime(inventory.fetchedAt)}
        </span>
      ) : null}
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
  if (load === 'error' || !inventory) {
    return shell(
      <div className="rv-state" role="alert">
        <p>Could not read the cluster.</p>
        <p className="rv-muted">
          The Orbital server could not reach the Kubernetes API. Findings still work; only live resources are
          unavailable.
        </p>
        <button type="button" className="ov-btn ov-btn--primary" onClick={() => void refresh()}>
          Retry
        </button>
      </div>,
    );
  }

  const q = query.trim().toLowerCase();
  const match = (name: string) => !q || name.toLowerCase().includes(q);
  const pods = inventory.pods.filter((p) => match(p.name) && (!problemsOnly || p.problem));
  const deployments = inventory.deployments.filter((d) => match(d.name) && (!problemsOnly || d.problem));
  const services = inventory.services.filter((s) => match(s.name) && (!problemsOnly || s.exposed));
  const podsRunning = inventory.pods.filter((p) => !p.problem).length;
  const podsNeedingAttention = inventory.pods.length - podsRunning;
  const exposed = inventory.services.filter((s) => s.exposed).length;
  const restarts = inventory.pods.reduce((n, p) => n + p.restarts, 0);

  const tabs: Array<{ key: Tab; label: string; count: number }> = [
    { key: 'pods', label: 'Pods', count: inventory.pods.length },
    { key: 'deployments', label: 'Deployments', count: inventory.deployments.length },
    { key: 'services', label: 'Services', count: inventory.services.length },
  ];
  const wide = issues.byKindWide.get(tab);

  return shell(
    <>
      <header className="rv-header">
        <h1 className="rv-title">
          Resources <span className="rv-ns mono">ns/{inventory.namespace}</span>
        </h1>
        <p className="rv-sub">What is running in the watched namespace right now, read live from the cluster.</p>
      </header>

      <section className="rv-tiles" aria-label="summary">
        <div className="rv-tile">
          <span className="rv-tile__value">
            {podsRunning}
            <span className="rv-tile__of"> / {inventory.pods.length}</span>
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
          {tab === 'services' ? 'Exposed only' : 'Needs attention only'}
        </label>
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
                  <td className="mono">{p.ready}</td>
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

      {(tab === 'pods' ? pods : tab === 'deployments' ? deployments : services).length === 0 ? (
        <p className="rv-state rv-muted">Nothing matches.</p>
      ) : null}
    </>,
  );
}
