import { z } from 'zod';
import { K8S_NAMESPACE_RE } from '../scope/watch-scope.js';
import { ClusterIdSchema, LOCAL_CLUSTER_ID } from '../verdict/cluster.js';

/** `clusters.json`, rendered by the chart from `clusters:` (ADR 0013). Everything here is non-secret: the
 *  credential is two files in `credentialsDir` (`token`, `ca.crt`), never a value. The schema is strict so no
 *  field can smuggle a token, a kubeconfig or `skipTLSVerify` in. */
const SERVER = /^https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** A remote cluster is watched through an explicit `watch.namespaces` list only (ADR 0013 D16): same key and same
 *  DNS-label validation as the local watch scope, but never `all`/selectors, which need a cluster-wide read. */
const RemoteWatchSchema = z.object({
  namespaces: z.array(z.string().regex(K8S_NAMESPACE_RE)).min(1).max(5),
}).strict();

const RemoteClusterEntrySchema = z.object({
  name: ClusterIdSchema,
  displayName: z.string().max(64).optional(),
  server: z.string().regex(SERVER),
  tlsServerName: z.string().max(253).optional(),
  // Exactly the chart's per-cluster mount (one DNS-style segment under it): a config must not be able to point the
  // token reader at another directory, the pod's own ServiceAccount token included.
  credentialsDir: z.string().regex(/^\/etc\/orbital-clusters\/creds\/[a-z0-9]([-a-z0-9]*[a-z0-9])?$/),
  watch: RemoteWatchSchema,
  scheduleOffsetMs: z.number().int().min(0).default(0),
  maxUsdPerDay: z.number().positive(),
  probeTimeoutMs: z.number().int().min(1000).max(60000).default(5000),
  backoffMaxMs: z.number().int().min(60000).default(3600000),
}).strict();

const ClustersFileSchema = z.object({
  version: z.literal(1),
  clusters: z.array(RemoteClusterEntrySchema).max(8),
}).strict();

export interface RemoteClusterConfig {
  name: string;
  displayName: string;
  server: string;
  tlsServerName?: string;
  credentialsDir: string;
  /** 1-5 explicit namespaces (from `watch.namespaces`). */
  namespaces: string[];
  scheduleOffsetMs: number;
  maxUsdPerDay: number;
  probeTimeoutMs: number;
  backoffMaxMs: number;
}

export class ClusterConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClusterConfigError';
  }
}

/** Parses and validates `clusters.json`. Throws ClusterConfigError whose message lists issue paths and zod's
 *  fixed messages only: never an input value, so a mistyped token cannot leak through an error. */
export function parseClustersFile(raw: unknown, opts: { globalMaxUsdPerDay: number }): RemoteClusterConfig[] {
  const parsed = ClustersFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`);
    throw new ClusterConfigError(`invalid clusters config: ${issues.join('; ')}`);
  }
  const seen = new Set<string>();
  let capSum = 0;
  const clusters = parsed.data.clusters.map((c): RemoteClusterConfig => {
    if (c.name === LOCAL_CLUSTER_ID) {
      throw new ClusterConfigError(`cluster name "${LOCAL_CLUSTER_ID}" is reserved for the cluster Orbital runs in`);
    }
    if (seen.has(c.name)) throw new ClusterConfigError(`duplicate cluster name "${c.name}"`);
    seen.add(c.name);
    if (new Set(c.watch.namespaces).size !== c.watch.namespaces.length) {
      throw new ClusterConfigError(`cluster "${c.name}": duplicate namespace in watch.namespaces`);
    }
    capSum += c.maxUsdPerDay;
    return {
      name: c.name,
      displayName: c.displayName ?? c.name,
      server: c.server,
      ...(c.tlsServerName ? { tlsServerName: c.tlsServerName } : {}),
      credentialsDir: c.credentialsDir,
      namespaces: c.watch.namespaces,
      scheduleOffsetMs: c.scheduleOffsetMs,
      maxUsdPerDay: c.maxUsdPerDay,
      probeTimeoutMs: c.probeTimeoutMs,
      backoffMaxMs: c.backoffMaxMs,
    };
  });
  if (opts.globalMaxUsdPerDay > 0 && capSum >= opts.globalMaxUsdPerDay) {
    throw new ClusterConfigError(
      `remote clusters' maxUsdPerDay sum to ${capSum}, which leaves the local cluster no reserve under the global cap ` +
      `of ${opts.globalMaxUsdPerDay}; the sum must be lower`,
    );
  }
  return clusters;
}
