import { ALL_NAMESPACES, type NamespaceSummaryRow } from '../namespace-summary.js';
import './namespace-summary.css';

/** Overview filter for a multi-namespace watch scope: a select plus a per-namespace count of open
 *  findings. Namespace names come from the cluster and are rendered as React text nodes only. */
export function NamespaceSummary({
  rows,
  selected,
  onSelect,
}: {
  rows: NamespaceSummaryRow[];
  selected: string;
  onSelect: (namespace: string) => void;
}) {
  return (
    <div className="ns-summary">
      <label className="ns-summary__select">
        Namespace
        <select aria-label="Namespace" value={selected} onChange={(e) => onSelect(e.target.value)}>
          <option value={ALL_NAMESPACES}>All namespaces</option>
          {rows.map((r) => (
            <option key={r.namespace} value={r.namespace}>{r.namespace}</option>
          ))}
        </select>
      </label>
      <ul className="ns-summary__rows" aria-label="Open findings by namespace">
        {rows.map((r) => (
          <li key={r.namespace}>
            <button
              type="button"
              className={'ns-summary__row mono' + (r.open > 0 ? ' ns-summary__row--open' : '')}
              aria-pressed={selected === r.namespace}
              onClick={() => onSelect(r.namespace)}
            >
              <span className="ns-summary__name">{r.namespace}</span>
              <span>{r.open} open</span>
              {r.highestSeverity ? <span>{r.highestSeverity}</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
