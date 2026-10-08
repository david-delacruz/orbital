import * as fs from 'node:fs';
import { ClusterConfigError, parseClustersFile, type RemoteClusterConfig } from '@orbital/core';
import { staticNamespaceFromEnv } from './scope-resolver.js';

export const SERVER_CLUSTERS = Symbol('SERVER_CLUSTERS');

export interface LocalClusterEntry {
  id: 'local';
  displayName: string;
  kind: 'in-cluster';
  /** The one fixed namespace the local scope names; empty when the scope is resolved at runtime. */
  namespaces: string[];
}

/** Shown on /health and /api/clusters when the clusters file exists but cannot be used. Fixed text: the detail
 *  (schema paths) goes to the server log only, and nothing here can carry an address, a path or a value. */
export const CLUSTER_CONFIG_ERROR_MESSAGE =
  'The remote clusters configuration is invalid; no remote cluster is observed until it is fixed. See the server log.';

export interface ServerClusters {
  local: LocalClusterEntry;
  remote: RemoteClusterConfig[];
  /** Set only when ORBITAL_CLUSTERS_PATH names a file that was rejected (or TLS verification is off): every
   *  remote cluster is then absent, which must not look like "none configured". */
  configError?: string;
}

/** The clusters the control room knows (ADR 0013): the one Orbital runs in plus the remote entries of the
 *  chart-rendered `clusters.json` named by ORBITAL_CLUSTERS_PATH, parsed with the same schema the orchestrator
 *  uses. A bad, unreadable or unsafe file yields local only plus one error line that carries schema paths at most,
 *  never the file's contents or path: the server must still serve verdicts. */
export function readServerClusters(env: Record<string, string | undefined> = process.env): ServerClusters {
  const fixed = staticNamespaceFromEnv(env);
  const local: LocalClusterEntry = {
    id: 'local',
    displayName: env.ORBITAL_CLUSTER_NAME?.trim() || 'local',
    kind: 'in-cluster',
    namespaces: fixed ? [fixed] : [],
  };
  const path = env.ORBITAL_CLUSTERS_PATH;
  if (!path) return { local, remote: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(path, 'utf8')) as unknown;
    const remote = parseClustersFile(raw, { globalMaxUsdPerDay: Number(env.ORBITAL_MAX_USD_PER_DAY) || 0 });
    if (remote.length > 0 && env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === '0') {
      console.error('[server] ERROR remote clusters disabled: NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate verification');
      return { local, remote: [], configError: CLUSTER_CONFIG_ERROR_MESSAGE };
    }
    return { local, remote };
  } catch (err) {
    // ClusterConfigError lists schema paths and fixed messages only. Anything else (fs, JSON) can carry the path
    // or a fragment of the file, so it gets a fixed sentence.
    console.error(`[server] ERROR remote clusters disabled: ${err instanceof ClusterConfigError ? err.message : 'clusters config unreadable'}`);
    return { local, remote: [], configError: CLUSTER_CONFIG_ERROR_MESSAGE };
  }
}
