import { useEffect, useState } from 'react';
// orbitsInvolved is a real value import; pull it from the browser-safe '@orbital/core/verdict'
// subpath instead of the package root -- the root barrel transitively re-exports
// prometheus-sink.ts (node:http) and audit-log (fs), which Vite cannot load client-side.
import { orbitsInvolved, type Verdict } from '@orbital/core/verdict';
import { fetchVerdictById } from '../api-client.js';
import { formatRelativeTime } from '../format-relative-time.js';

type LoadStatus = 'loading' | 'ready' | 'error';

// Evidence.rawEventRef (packages/core/src/verdict/evidence.ts) is an unconstrained z.string() --
// rendering it as an unvalidated <a href> is an XSS/open-redirect risk. Only schemes explicitly
// known to be safe navigation targets are allowed; anything else renders as plain text.
const SAFE_EVENT_REF_SCHEME = /^(https?|k8s):/;

function isSafeEventRef(ref: string): boolean {
  return SAFE_EVENT_REF_SCHEME.test(ref);
}

export function VerdictDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [verdict, setVerdict] = useState<Verdict | undefined>();
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');

  useEffect(() => {
    let cancelled = false;
    // REM-FIX HIGH (recheck of 44fcdb5's own SSE-subscription fix): the initial fetch and the
    // SSE subscription both start in this same effect with no ordering guarantee between them.
    // If a 'verdict' SSE event for this id arrives BEFORE fetchVerdictById() resolves, the SSE
    // handler already sets the fresher state -- the fetch's own `.then`/`.catch` must then skip
    // applying its (now-stale) result instead of unconditionally overwriting it.
    let sseDeliveredUpdate = false;
    setLoadStatus('loading');
    setVerdict(undefined);

    fetchVerdictById(id)
      .then((v) => {
        if (cancelled || sseDeliveredUpdate) return;
        if (!v) {
          setLoadStatus('error');
          return;
        }
        setVerdict(v);
        setLoadStatus('ready');
      })
      .catch((err) => {
        console.error('failed to load verdict', err);
        if (!cancelled && !sseDeliveredUpdate) setLoadStatus('error');
      });

    // REM-FIX HIGH (post-close holistic recheck, finding 3): subscribe to the same live-update
    // channel OrbitalView already uses -- a user who opens a verdict and leaves it open must
    // see status transitions / new evidence without needing to navigate back and re-open it.
    const source = new EventSource('/events');
    source.addEventListener('verdict', (e) => {
      const updated: Verdict = JSON.parse((e as MessageEvent).data);
      if (updated.id !== id) return; // only the currently-displayed verdict is relevant here
      sseDeliveredUpdate = true;
      setVerdict(updated);
      setLoadStatus('ready');
    });

    return () => {
      cancelled = true;
      source.close();
    };
  }, [id]);

  if (loadStatus === 'error') {
    return (
      <div className="verdict-detail verdict-detail--error">
        <button className="verdict-detail__back" onClick={onBack}>← Back</button>
        <p role="alert">Unable to load verdict {id} — please try again.</p>
      </div>
    );
  }

  if (loadStatus === 'loading' || !verdict) {
    return <div className="verdict-detail verdict-detail--loading">Loading {id}…</div>;
  }

  return (
    <div className="verdict-detail">
      <button className="verdict-detail__back" onClick={onBack}>← Back</button>
      <header className="verdict-detail__header">
        <span>{verdict.id}</span>{' '}
        <span className="verdict-detail__severity-badge" data-severity={verdict.severity.toLowerCase()}>
          {verdict.severity}
        </span>
        <span>confidence {verdict.confidence}</span>
        <p className="verdict-detail__confidence-callout">
          WHY CONFIDENCE {verdict.confidence}: {verdict.confidenceRationale}
        </p>
        <span>{verdict.status}</span>
        <span>{verdict.issuedAt} ({formatRelativeTime(verdict.issuedAt)})</span>
        <span>{orbitsInvolved(verdict).length} orbit{orbitsInvolved(verdict).length === 1 ? '' : 's'} involved</span>
        <h1>{verdict.title}</h1>
        <p>{verdict.whatHappened}</p>
      </header>
      <section aria-label="timeline" className="verdict-detail__timeline">
        <h2>Timeline</h2>
        {verdict.timeline.map((t, i) => (
          <div key={i}>
            {t.time} · {t.orbit} · {t.summary}{t.detail ? ` — ${t.detail}` : ''}
            {t.evidenceRef && <a href={`#evidence-${t.evidenceRef}`}>Evidence {t.evidenceRef}</a>}
          </div>
        ))}
      </section>
      <section aria-label="evidence" className="verdict-detail__evidence">
        <h2>Evidence</h2>
        {verdict.evidence.map((e) => (
          <div key={e.id} id={`evidence-${e.id}`}>
            {e.source} · {e.timestamp}
            <pre>
              {Object.keys(e.rawFields).length === 0
                ? 'No additional raw fields available.'
                : JSON.stringify(e.rawFields, null, 2)}
            </pre>
            {isSafeEventRef(e.rawEventRef)
              ? <a href={e.rawEventRef}>Open raw event</a>
              : <span>{e.rawEventRef}</span>}
          </div>
        ))}
      </section>
      <section aria-label="checked" className="verdict-detail__checked">
        <h2>Checked and ruled out</h2>
        {verdict.checked.map((c, i) => (
          <div key={i}>
            <span className={c.reassuring ? 'checked__icon checked__icon--reassuring' : 'checked__icon checked__icon--inconclusive'}>
              {c.reassuring ? '✓' : '⚠'}
            </span>{' '}
            {c.claim} — {c.reason}
          </div>
        ))}
      </section>
      <section aria-label="recommendation" className="verdict-detail__recommendation">
        <h2>Recommendation</h2>
        <p>{verdict.recommendation.action}</p>
        {verdict.recommendation.suggestedManifests.length > 0 && (
          <p className="verdict-detail__suggested-manifests">
            Suggested manifests are attached to the report.
          </p>
        )}
        <p>Blast radius: {verdict.recommendation.blastRadius}</p>
        <p className="verdict-detail__reversibility">
          Reversibility: {verdict.recommendation.reversibility}
          {verdict.recommendation.reversibilityNote ? ` — ${verdict.recommendation.reversibilityNote}` : ''}
        </p>
      </section>
      <section aria-label="affected-asset" className="verdict-detail__affected-asset">
        <h2>Affected asset</h2>
        {Object.entries(verdict.affectedAsset).map(([k, v]) => (
          <div key={k}>{k}: {String(v)}</div>
        ))}
      </section>
      <section aria-label="investigation-trace" className="verdict-detail__investigation-trace">
        <h2>Investigation trace</h2>
        <p>{verdict.investigationTrace.durationSeconds}s · €{verdict.investigationTrace.costEur}</p>
        <ol>
          {verdict.investigationTrace.steps.map((s, i) => (
            <li key={i}>
              <span className="investigation-trace__tier">{s.tier}</span>
              {s.actor ? ` · ${s.actor}` : ''} — {s.description}
            </li>
          ))}
        </ol>
      </section>
      <section aria-label="related" className="verdict-detail__related">
        <h2>Related</h2>
        {verdict.relatedVerdicts.map((r) => (
          <div key={r.id}>
            <span
              className={`severity-dot severity-dot--${(r.severity ?? 'unknown').toLowerCase()}`}
              aria-hidden="true"
            />
            <span>{r.title}</span> — <span>{r.id}</span> · <span>{r.orbit}</span>
            {r.severity && <span> · {r.severity}</span>}
            <span> · {formatRelativeTime(r.issuedAt)}</span> — <span>{r.relation}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
