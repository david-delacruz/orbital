import { LOCAL_CLUSTER_ID, type RemoteClusterConfig } from '@orbital/core';
import { KubeClusterReader, createClusterApis, type ClusterApis, type ClusterReader } from './cluster-reader.js';
import type { ResolvedScope, ScopeSource } from './scope-resolver.js';
import { buildRemoteKubeConfig } from './remote-kubeconfig.js';

export const CLUSTER_REGISTRY = Symbol('CLUSTER_REGISTRY');

/** Open requests per remote cluster: a verdict reads at most 10 evidence items and an inventory makes 3 lists, so
 *  this never throttles real use, but a server that never answers can hold at most this many sockets. */
const MAX_IN_FLIGHT_PER_CLUSTER = 16;

export class UnknownClusterError extends Error {
  constructor() {
    super('unknown-cluster');
    this.name = 'UnknownClusterError';
  }
}

/** The scope of a remote cluster is exactly its configured `watch.namespaces`: no `listNamespace` call, no
 *  selector, so the namespace guard cannot be widened by anything the remote cluster says. */
class StaticScope implements ScopeSource {
  constructor(private readonly namespaces: readonly string[]) {}
  async scope(): Promise<ResolvedScope> {
    return { mode: 'list', namespaces: [...this.namespaces] };
  }
  async inScope(namespace: string): Promise<boolean> {
    return this.namespaces.includes(namespace);
  }
}

interface RemoteEntry {
  cfg: RemoteClusterConfig;
  reader?: ClusterReader;
}

/** One read-only reader per cluster (ADR 0013, BC7). `local` (or no id) is the reader the server already had.
 *  A remote reader is built lazily on first use, cached, and pinned to its configured namespaces, so the server
 *  still starts when no remote cluster is reachable and a verdict can only make the server read the namespaces
 *  of the cluster it is stamped with. */
export class ClusterReaderRegistry {
  private readonly remotes = new Map<string, RemoteEntry>();

  constructor(
    private readonly local: ClusterReader,
    remote: readonly RemoteClusterConfig[],
    private readonly makeApis: (cfg: RemoteClusterConfig) => ClusterApis = (cfg) => createClusterApis(buildRemoteKubeConfig(cfg)),
  ) {
    for (const cfg of remote) this.remotes.set(cfg.name, { cfg });
  }

  has(clusterId: string): boolean {
    return clusterId === LOCAL_CLUSTER_ID || this.remotes.has(clusterId);
  }

  reader(clusterId: string | undefined): ClusterReader {
    if (clusterId === undefined || clusterId === LOCAL_CLUSTER_ID) return this.local;
    const entry = this.remotes.get(clusterId);
    if (!entry) throw new UnknownClusterError();
    entry.reader ??= new LazyRemoteReader(entry.cfg, this.makeApis);
    return entry.reader;
  }
}

class LazyRemoteReader implements ClusterReader {
  private inner: KubeClusterReader | undefined;
  constructor(private readonly cfg: RemoteClusterConfig, private readonly makeApis: (cfg: RemoteClusterConfig) => ClusterApis) {}
  private get(): KubeClusterReader {
    this.inner ??= new KubeClusterReader(this.makeApis(this.cfg), new StaticScope(this.cfg.namespaces), this.cfg.name, {
      timeoutMs: this.cfg.probeTimeoutMs,
      maxInFlight: MAX_IN_FLIGHT_PER_CLUSTER,
    });
    return this.inner;
  }
  scope() { return this.get().scope(); }
  inventory(namespace?: string) { return this.get().inventory(namespace); }
  observe(ref: string, snapshot: Record<string, unknown>) { return this.get().observe(ref, snapshot); }
}
