import { ClusterIdSchema, LOCAL_CLUSTER_ID, clusterOf } from '@orbital/core/verdict';
import type { Verdict } from '@orbital/core';

/** The switcher's "every cluster" choice. `*` is not a valid cluster id, so it can never collide with a cluster
 *  that happens to be named "all". */
export const ALL_CLUSTERS = '*';

const STORAGE_KEY = 'orbital.cluster';

/** A verdict stamped with a cluster other than the one Orbital runs in (never offers Apply). */
export function isRemoteVerdict(v: Verdict): boolean {
  return clusterOf(v) !== LOCAL_CLUSTER_ID;
}

/** `*` keeps everything; an id keeps that cluster's verdicts (`local` includes the unstamped ones). */
export function filterByCluster(verdicts: Verdict[], selection: string): Verdict[] {
  if (selection === ALL_CLUSTERS) return verdicts;
  return verdicts.filter((v) => clusterOf(v) === selection);
}

/** The saved selection, or `*` (all) when nothing valid is stored. Storage can be unavailable or hold anything
 *  (another tab, a hand edit), so a throw or a value that is not a cluster id is simply ignored. */
export function loadClusterSelection(): string {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored && stored !== ALL_CLUSTERS && ClusterIdSchema.safeParse(stored).success) return stored;
  } catch {
    // storage unavailable: fall through
  }
  return ALL_CLUSTERS;
}

export function saveClusterSelection(selection: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, selection);
  } catch {
    // storage unavailable: the selection just does not persist
  }
}
