import { useEffect, useState } from 'react';
import type { Verdict } from '@orbital/core';
import { fetchVerdicts } from '../api-client.js';
import { formatRelativeTime } from '../format-relative-time.js';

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
}

/** This session's resolved scope decision: only the Workloads orbit is real through Phase 4
 *  (see `docs/screens/orbital-view-fields.md`). Every `orbit-status` payload -- the on-connect
 *  snapshot AND every live SSE event -- is filtered against this before it can reach the
 *  hardcoded "Workloads" node; other orbits (e.g. `orbit: 'Orchestrator'`, tagged by
 *  `packages/orchestrator/src/run.ts`'s budget-exhausted path) must never mislabel this node. */
const WORKLOADS_ORBIT_NAME = 'Workloads';

/** "current findings" for this panel means unresolved verdicts only -- Resolved/Dismissed/
 *  Inconclusive verdicts are real data but not an open finding requiring attention here. */
const OPEN_VERDICT_STATUSES = new Set(['Open', 'Investigating']);

const CLEAR_ORBIT_STATUS: OrbitStatus = {
  orbitName: WORKLOADS_ORBIT_NAME,
  status: 'clear',
  findingSummary: 'no open findings',
};

type LoadStatus = 'loading' | 'ready' | 'error';

function countBySeverity(verdicts: Verdict[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const v of verdicts) counts.set(v.severity, (counts.get(v.severity) ?? 0) + 1);
  return [...counts.entries()];
}

export function OrbitalView({ onSelectVerdict }: { onSelectVerdict: (id: string) => void }) {
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [orbitStatus, setOrbitStatus] = useState<OrbitStatus>(CLEAR_ORBIT_STATUS);
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');
  const [feedDegraded, setFeedDegraded] = useState(false);
  const [orchestratorHealth, setOrchestratorHealth] = useState<OrchestratorHealth | null>(null);

  useEffect(() => {
    let cancelled = false;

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
      if (status.orbitName !== WORKLOADS_ORBIT_NAME) return;
      setOrbitStatus(status);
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
      source.close();
    };
  }, []);

  if (loadStatus === 'error') {
    return (
      <div className="orbital-view orbital-view--error">
        <p role="alert" className="orbital-view__error-banner">
          Live data unavailable — unable to reach the orbital server.
        </p>
      </div>
    );
  }

  if (loadStatus === 'loading') {
    return (
      <div className="orbital-view orbital-view--loading">
        <p>Loading…</p>
      </div>
    );
  }

  const openVerdicts = verdicts.filter((v) => OPEN_VERDICT_STATUSES.has(v.status));

  return (
    <div className="orbital-view">
      {feedDegraded && (
        <p role="status" className="orbital-view__feed-degraded-banner">
          Live feed degraded — reconnecting…
        </p>
      )}
      {orchestratorHealth?.degraded && (
        <p role="alert" className="orbital-view__orchestrator-stale-banner">
          {orchestratorHealth.lastEntryAt
            ? `Orchestrator hasn't reported in ${formatRelativeTime(orchestratorHealth.lastEntryAt)} — investigate.`
            : "Orchestrator hasn't reported yet — investigate."}
        </p>
      )}
      <div className="orbital-view__orbit-column">
        <div className="core">prod cluster</div>
        <div className={`orbit-node orbit-node--${orbitStatus.status}`}>
          <span className="orbit-node__name">{WORKLOADS_ORBIT_NAME}</span>
          <span className="orbit-node__summary">{orbitStatus.findingSummary}</span>
        </div>
      </div>
      <div className="verdicts-panel">
        <div className="verdicts-panel__header">
          {openVerdicts.length === 0
            ? 'no open findings'
            : countBySeverity(openVerdicts)
                .map(([severity, count]) => `${count} ${severity.toLowerCase()}`)
                .join(', ')}
        </div>
        {openVerdicts.map((v, i) => (
          <button
            key={v.id}
            className={i === 0 ? 'verdict-card verdict-card--expanded' : 'verdict-card'}
            onClick={() => onSelectVerdict(v.id)}
          >
            <span className="verdict-card__severity" data-severity={v.severity.toLowerCase()}>{v.severity}</span>
            <span className="verdict-card__title">{v.title}</span>
            <span className="verdict-card__status">{v.status}</span>
            <span className="verdict-card__confidence">confidence {v.confidence}</span>
            <span className="verdict-card__issued-at">{formatRelativeTime(v.issuedAt)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
