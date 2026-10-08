import type { Verdict, Severity } from '@orbital/core';
import { severityRank } from './verdict-groups.js';

/** "current findings" means unresolved verdicts only: Resolved, Dismissed and Inconclusive verdicts are
 *  real data but not an open finding requiring attention. */
export const OPEN_VERDICT_STATUSES = new Set(['Open', 'Investigating']);

/** Label for open verdicts written before verdicts carried a namespace (ADR 0011 D5). */
export const NO_NAMESPACE = '(no namespace)';

export interface NamespaceSummaryRow {
  namespace: string;
  open: number;
  highestSeverity: Severity | null;
}

export function verdictNamespace(v: Verdict): string | undefined {
  return v.affectedAsset.namespace;
}

/** One row per namespace in the watch scope (zero counts included) plus any namespace that still has an
 *  open verdict, and a "(no namespace)" row only when such verdicts exist. Busiest first, then by name. */
export function summariseByNamespace(verdicts: Verdict[], scopeNamespaces: string[]): NamespaceSummaryRow[] {
  const rows = new Map<string, NamespaceSummaryRow>(
    scopeNamespaces.map((namespace) => [namespace, { namespace, open: 0, highestSeverity: null }]),
  );
  for (const verdict of verdicts) {
    if (!OPEN_VERDICT_STATUSES.has(verdict.status)) continue;
    const key = verdictNamespace(verdict) ?? NO_NAMESPACE;
    const row = rows.get(key) ?? { namespace: key, open: 0, highestSeverity: null };
    row.open += 1;
    if (row.highestSeverity === null || severityRank(verdict.severity) > severityRank(row.highestSeverity)) {
      row.highestSeverity = verdict.severity;
    }
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.open - a.open || a.namespace.localeCompare(b.namespace));
}

/** The "all namespaces" choice of the Overview filter. */
export const ALL_NAMESPACES = '__all__';

/** Whether a verdict is shown under the filter: every verdict under "all", only those stamped with the
 *  namespace otherwise (verdicts without one are hidden by a specific filter). */
export function matchesNamespaceFilter(verdict: Verdict, filter: string): boolean {
  if (filter === ALL_NAMESPACES) return true;
  if (filter === NO_NAMESPACE) return verdictNamespace(verdict) === undefined;
  return verdictNamespace(verdict) === filter;
}
