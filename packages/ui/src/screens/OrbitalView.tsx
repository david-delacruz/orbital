import { useEffect, useState } from 'react';
import type { Verdict } from '@orbital/core';
import { fetchVerdicts } from '../api-client.js';

interface OrbitStatus {
  orbitName: string;
  status: 'has-finding' | 'clear';
  findingSummary: string;
}

export function OrbitalView({ onSelectVerdict }: { onSelectVerdict: (id: string) => void }) {
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [orbitStatus, setOrbitStatus] = useState<OrbitStatus>({
    orbitName: 'Workloads',
    status: 'clear',
    findingSummary: 'no open findings',
  });

  useEffect(() => {
    fetchVerdicts()
      .then(setVerdicts)
      .catch((err) => console.error('failed to load verdicts', err));
    const source = new EventSource('/events');
    source.addEventListener('orbit-status', (e) => setOrbitStatus(JSON.parse((e as MessageEvent).data)));
    source.addEventListener('verdict', (e) => {
      const verdict: Verdict = JSON.parse((e as MessageEvent).data);
      setVerdicts((prev) => [verdict, ...prev.filter((v) => v.id !== verdict.id)]);
    });
    return () => source.close();
  }, []);

  return (
    <div className="orbital-view">
      <div className="core">prod cluster</div>
      <div className={`orbit-node orbit-node--${orbitStatus.status}`}>
        <span className="orbit-node__name">Workloads</span>
        <span className="orbit-node__summary">{orbitStatus.findingSummary}</span>
      </div>
      <div className="verdicts-panel">
        {verdicts.map((v, i) => (
          <button
            key={v.id}
            className={i === 0 ? 'verdict-card verdict-card--expanded' : 'verdict-card'}
            onClick={() => onSelectVerdict(v.id)}
          >
            <span className="verdict-card__severity">{v.severity}</span>
            <span className="verdict-card__title">{v.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
