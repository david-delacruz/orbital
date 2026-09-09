import { useEffect, useState } from 'react';
import type { Verdict } from '@orbital/core';
import { fetchVerdictById } from '../api-client.js';

export function VerdictDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [verdict, setVerdict] = useState<Verdict | undefined>();

  useEffect(() => {
    fetchVerdictById(id).then(setVerdict).catch((err) => console.error('failed to load verdict', err));
  }, [id]);

  if (!verdict) return <div className="verdict-detail verdict-detail--loading">Loading {id}…</div>;

  return (
    <div className="verdict-detail">
      <button onClick={onBack}>← Back</button>
      <header>
        <span>{verdict.id}</span> <span>{verdict.severity}</span>
        <span>confidence {verdict.confidence}</span>
        <h1>{verdict.title}</h1>
        <p>{verdict.whatHappened}</p>
      </header>
      <section aria-label="timeline">
        {verdict.timeline.map((t, i) => (
          <div key={i}>{t.time} · {t.orbit} · {t.summary}{t.detail ? ` — ${t.detail}` : ''}</div>
        ))}
      </section>
      <section aria-label="evidence">
        {verdict.evidence.map((e) => (
          <div key={e.id}>{e.source} · {e.timestamp}<pre>{JSON.stringify(e.rawFields, null, 2)}</pre></div>
        ))}
      </section>
      <section aria-label="checked">
        {verdict.checked.map((c, i) => (
          <div key={i}>{c.reassuring ? '✓' : '⚠'} {c.claim} — {c.reason}</div>
        ))}
      </section>
      <section aria-label="recommendation">
        <p>{verdict.recommendation.action}</p>
        <p>Blast radius: {verdict.recommendation.blastRadius}</p>
      </section>
      <section aria-label="affected-asset">
        {Object.entries(verdict.affectedAsset).map(([k, v]) => (
          <div key={k}>{k}: {String(v)}</div>
        ))}
      </section>
      <section aria-label="investigation-trace">
        <p>{verdict.investigationTrace.durationSeconds}s · €{verdict.investigationTrace.costEur}</p>
      </section>
      <section aria-label="related">
        {verdict.relatedVerdicts.map((r) => (<div key={r.id}>{r.title} — {r.relation}</div>))}
      </section>
    </div>
  );
}
