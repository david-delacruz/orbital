import { CLUSTER_FAILURE_MESSAGE, CLUSTER_HEALTH_STATES, type ClusterHealth, type ClusterHealthState } from '@orbital/core';
import type { InvestigationHealth } from '../investigation-health.js';
import type { SetupStatus } from '../status/setup-status.js';
import type { VerdictStoreService } from '../verdict-store.service.js';
import type { ServerClusters } from './clusters-config.js';

export const CLUSTER_HEALTH_SOURCE = Symbol('CLUSTER_HEALTH_SOURCE');

/** Asks the orchestrator (same pod, localhost) for the health of every remote cluster. */
export type ClusterHealthSource = () => Promise<unknown>;

export interface ClusterSummary extends ClusterHealth {
  investigations: InvestigationHealth;
  setup: SetupStatus;
  /** Only on the local entry, only when the clusters file was rejected: why no remote cluster is listed. */
  configError?: string;
}

/** `GET /api/clusters` is unauthenticated, so the orchestrator is asked at most once per this long, however many
 *  requests arrive; the cached answer (or the cached failure) is served in between. */
const REFRESH_TTL_MS = 5_000;

const REMOTE_STATES: ReadonlySet<string> = new Set(CLUSTER_HEALTH_STATES.filter((s) => s !== 'local'));

function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) || new Date(t).toISOString() !== v ? null : v;
}

/** Builds a remote cluster's health from the orchestrator's reply WITHOUT trusting its free text: the identity
 *  (id, display name, namespaces) comes from the server's own config, the message is re-derived from the state's
 *  fixed sentence, timestamps must be exact ISO strings, and every other field is dropped. A reply that says
 *  anything else about a cluster cannot put an address, a token or a namespace into the API. */
function sanitizeRemote(base: ClusterHealth, reply: unknown): ClusterHealth {
  if (typeof reply !== 'object' || reply === null) return base;
  const r = reply as Record<string, unknown>;
  const state = typeof r.state === 'string' && REMOTE_STATES.has(r.state) ? (r.state as ClusterHealthState) : 'unknown';
  const failures = typeof r.consecutiveFailures === 'number' && Number.isInteger(r.consecutiveFailures) && r.consecutiveFailures >= 0
    ? Math.min(r.consecutiveFailures, 1_000_000) : 0;
  return {
    ...base,
    state,
    message: state in CLUSTER_FAILURE_MESSAGE ? CLUSTER_FAILURE_MESSAGE[state as keyof typeof CLUSTER_FAILURE_MESSAGE] : null,
    lastCheckedAt: isoOrNull(r.lastCheckedAt),
    lastOkAt: isoOrNull(r.lastOkAt),
    consecutiveFailures: failures,
    nextAttemptAt: isoOrNull(r.nextAttemptAt),
    tokenExpiresAt: isoOrNull(r.tokenExpiresAt),
  };
}

/** The clusters the control room lists (ADR 0013 D18): the local one plus the configured remote ones, each with
 *  the orchestrator's reachability state and the investigation health and setup status read from that cluster's
 *  own records. */
export class ClustersService {
  private remoteHealth = new Map<string, ClusterHealth>();
  private lastAskedAt: number | undefined;
  private inFlight: Promise<void> | undefined;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly clusters: ServerClusters,
    private readonly store: Pick<VerdictStoreService, 'investigationHealthFor' | 'setupFor'>,
    private readonly source: ClusterHealthSource,
    opts: { ttlMs?: number; now?: () => number } = {},
  ) {
    this.ttlMs = opts.ttlMs ?? REFRESH_TTL_MS;
    this.now = opts.now ?? Date.now;
  }

  hasRemote(): boolean {
    return this.clusters.remote.length > 0;
  }

  /** The fixed sentence for a rejected clusters file, else undefined. */
  configError(): string | undefined {
    return this.clusters.configError;
  }

  knownIds(): string[] {
    return ['local', ...this.clusters.remote.map((c) => c.name)];
  }

  private localHealth(): ClusterHealth {
    const l = this.clusters.local;
    return {
      id: l.id, displayName: l.displayName, kind: l.kind, namespaces: [...l.namespaces], state: 'local', message: null,
      lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null,
    };
  }

  private unknownHealth(c: ServerClusters['remote'][number]): ClusterHealth {
    return {
      id: c.name, displayName: c.displayName, kind: 'remote', namespaces: [...c.namespaces], state: 'unknown', message: null,
      lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null,
    };
  }

  /** The last snapshot, synchronously (what /health reads). Remote clusters are `unknown` until a refresh. */
  health(): ClusterHealth[] {
    return [this.localHealth(), ...this.clusters.remote.map((c) => this.remoteHealth.get(c.name) ?? this.unknownHealth(c))];
  }

  /** Re-reads the orchestrator's cluster health, at most once per TTL and single flight: callers inside the TTL get
   *  the last answer, callers during an ask join it. Never throws: a failed or malformed reply leaves every remote
   *  cluster `unknown` (and is cached for the TTL too, so a dead orchestrator is not hammered). */
  async refresh(): Promise<void> {
    if (!this.hasRemote()) return;
    if (this.inFlight) return this.inFlight;
    if (this.lastAskedAt !== undefined && this.now() - this.lastAskedAt < this.ttlMs) return;
    this.lastAskedAt = this.now();
    this.inFlight = this.ask().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async ask(): Promise<void> {
    let reply: unknown;
    try {
      reply = await this.source();
    } catch {
      reply = undefined; // the message can carry the loopback address; there is nothing for an operator in it
    }
    const byId = new Map<string, unknown>();
    if (Array.isArray(reply)) {
      for (const item of reply) {
        if (typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string') byId.set((item as { id: string }).id, item);
      }
    }
    this.remoteHealth = new Map(this.clusters.remote.map((c) => [c.name, sanitizeRemote(this.unknownHealth(c), byId.get(c.name))]));
  }

  async summaries(): Promise<ClusterSummary[]> {
    await this.refresh();
    return this.health().map((h) => ({
      ...h,
      investigations: this.store.investigationHealthFor(h.id),
      setup: this.store.setupFor(h.id, { namespace: h.namespaces.length === 1 ? h.namespaces[0]! : null }),
      ...(h.id === 'local' && this.clusters.configError ? { configError: this.clusters.configError } : {}),
    }));
  }
}
