import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { ClusterSummary } from '../api-client.js';
import { ALL_CLUSTERS } from '../cluster-filter.js';
import './cluster-switcher.css';

export type ClusterDot = 'ok' | 'muted' | 'alert';

/** reachable and local are healthy, pending/unknown are "not known yet", everything else needs attention. */
export function clusterDot(state: ClusterSummary['state']): ClusterDot {
  if (state === 'local' || state === 'reachable') return 'ok';
  if (state === 'pending' || state === 'unknown') return 'muted';
  return 'alert';
}

interface Option {
  value: string;
  label: string;
  state?: ClusterSummary['state'];
  description?: string | null;
}

/** Picks which cluster the verdict list and the Resources view show. Renders nothing for one cluster, so a
 *  single-cluster install looks exactly as before. Labels come from operator config and `description` is the
 *  server's fixed sentence for the state; both render as plain text. */
export function ClusterSwitcher({
  clusters,
  selection,
  onSelect,
}: {
  clusters: ClusterSummary[];
  selection: string;
  onSelect: (selection: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();

  const options: Option[] = [
    { value: ALL_CLUSTERS, label: 'All clusters' },
    ...clusters.map((c) => ({ value: c.id, label: c.displayName, state: c.state, description: c.message })),
  ];

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (clusters.length <= 1) return null;

  const selected = options.find((o) => o.value === selection) ?? options[0]!;

  const openList = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === selected.value)));
    setOpen(true);
  };
  const choose = (value: string) => {
    onSelect(value);
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openList();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(options.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(options[active]!.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div className="cluster-switcher" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="cluster-switcher__button mono"
        aria-label="Cluster"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
      >
        {selected.state ? <span className="cluster-switcher__dot" data-health={clusterDot(selected.state)} aria-hidden="true" /> : null}
        <span className="cluster-switcher__label">{selected.label}</span>
      </button>
      {open ? (
        <ul id={listId} role="listbox" aria-label="Cluster" className="cluster-switcher__list" tabIndex={-1}>
          {options.map((o, i) => (
            <li
              key={o.value}
              role="option"
              aria-selected={o.value === selected.value}
              className={`cluster-switcher__option${i === active ? ' is-active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(o.value)}
            >
              {o.state ? <span className="cluster-switcher__dot" data-health={clusterDot(o.state)} aria-hidden="true" /> : null}
              <span className="cluster-switcher__option-label">{o.label}</span>
              {o.description ? <span className="cluster-switcher__option-desc">{o.description}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
