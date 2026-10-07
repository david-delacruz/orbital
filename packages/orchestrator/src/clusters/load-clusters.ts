import * as fs from 'node:fs';
import { ClusterConfigError, parseClustersFile, type RemoteClusterConfig } from '@orbital/core';

export interface LoadedClusters {
  clusters: RemoteClusterConfig[];
  /** A fixed or schema-path-only sentence. Never file contents, never a path. */
  error?: string;
}

/** Reads the chart-rendered `clusters.json` named by ORBITAL_CLUSTERS_PATH (ADR 0013 D11). Unset = no remote
 *  clusters, nothing to log (zero-config). A missing, unreadable, malformed or invalid file yields no remote
 *  clusters plus one error sentence, so the orchestrator runs local-only instead of failing to start. */
export function loadRemoteClusters(env: Record<string, string | undefined> = process.env): LoadedClusters {
  const path = env.ORBITAL_CLUSTERS_PATH;
  if (!path) return { clusters: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(path, 'utf8')) as unknown;
    const clusters = parseClustersFile(raw, { globalMaxUsdPerDay: Number(env.ORBITAL_MAX_USD_PER_DAY) || 0 });
    // client-node only ever turns verification OFF (skipTLSVerify) and otherwise defers to this process-wide
    // switch, so the pinned CA would stop meaning anything. Refuse rather than observe a cluster unverified.
    if (clusters.length > 0 && env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === '0') {
      return { clusters: [], error: 'NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate verification; remote clusters are disabled until it is unset' };
    }
    return { clusters };
  } catch (err) {
    // Deliberately not rethrown: a bad clusters file must never stop the local cluster being observed. Only a
    // ClusterConfigError message is shown (it lists schema paths, never values); a read or JSON error gets a
    // fixed sentence because its message can carry the path or a fragment of the file.
    return { clusters: [], error: err instanceof ClusterConfigError ? err.message : 'clusters config unreadable' };
  }
}
