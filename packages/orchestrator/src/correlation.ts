import type { Verdict } from '@orbital/core';

export interface RunEntry {
  investigationKind: string;
  verdict: Verdict;
}

/** Subject key = {investigationKind, affectedAsset} per this plan's design — window is one run
 *  (a full cross-run correlation window is a config knob deferred to a later phase; a single
 *  run's scope is sufficient to prove the "no duplicates" accept line). First-seen wins.
 *  Covers all 6 AffectedAssetSchema fields (pod, namespace, node, image, serviceAccount, owner)
 *  so distinct subjects (e.g. same pod, different image) are never silently collapsed. */
function subjectKey(entry: RunEntry): string {
  const a = entry.verdict.affectedAsset;
  return JSON.stringify([
    entry.investigationKind,
    a.namespace ?? null, a.pod ?? null, a.serviceAccount ?? null, a.node ?? null, a.owner ?? null,
    a.image ?? null,
  ]);
}

export function dedupBySubject(entries: RunEntry[]): RunEntry[] {
  const seen = new Set<string>();
  const result: RunEntry[] = [];
  for (const entry of entries) {
    const key = subjectKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}
