import type { ClusterHealth, RemoteClusterConfig } from '@orbital/core';
import {
  classifyProbeError, initialClusterHealth, nextHealth, ProbeTimeoutError, type ProbeOutcome,
} from './cluster-health.js';

export interface ClusterGateOptions {
  cluster: RemoteClusterConfig;
  /** A cheap authenticated read against the remote API using the remote credential and CA. main.ts passes
   *  `() => core.listNamespacedPod({ namespace, limit: 1 }).then(() => undefined)`. Resolves = reachable. */
  probe: () => Promise<void>;
  /** The token's `exp`, read from the mounted file; null when unknown. */
  readExpiry: () => Date | null;
  /** Called once per transition into a failing state (the Inconclusive reachability record). Failures are
   *  logged by class name only and never thrown. */
  onTransition: (health: ClusterHealth) => Promise<void>;
  now?: () => number;
  /** How long a successful probe is trusted before the next run probes again. */
  cacheMs?: number;
}

const DAY_MS = 86_400_000;
const EXPIRY_WARNING_MS = 14 * DAY_MS;

/** Decides, before every run of one remote cluster's loops, whether that cluster answers (ADR 0013 D11). A
 *  closed gate makes the run skip with no tool call, no model call and no spend. Its own backoff means a dead
 *  cluster is probed at most every `min(backoffMaxMs, 30 s * 2^(n-1))`, and local loops never wait on it:
 *  each cluster has its own gate and nothing else reads it. */
export class ClusterGate {
  private current: ClusterHealth;
  private inflight: Promise<boolean> | undefined;
  private readonly now: () => number;
  private readonly cacheMs: number;

  constructor(private readonly opts: ClusterGateOptions) {
    this.now = opts.now ?? Date.now;
    this.cacheMs = opts.cacheMs ?? 30_000;
    this.current = initialClusterHealth({
      id: opts.cluster.name, displayName: opts.cluster.displayName, namespaces: opts.cluster.namespaces,
    });
  }

  /** True when the cluster answered recently enough to run against it. Single-flight. */
  ready(): Promise<boolean> {
    if (this.inflight) return this.inflight;
    const now = this.now();
    const { state, lastOkAt, consecutiveFailures, nextAttemptAt } = this.current;
    if (state === 'reachable' && lastOkAt !== null && now - Date.parse(lastOkAt) < this.cacheMs) {
      return Promise.resolve(true);
    }
    if (consecutiveFailures > 0 && nextAttemptAt !== null && now < Date.parse(nextAttemptAt)) {
      return Promise.resolve(false);
    }
    const run = this.check().finally(() => { this.inflight = undefined; });
    this.inflight = run;
    return run;
  }

  health(): ClusterHealth {
    const expiry = this.safeExpiry();
    const health: ClusterHealth = { ...this.current, namespaces: [...this.current.namespaces], tokenExpiresAt: expiry ? expiry.toISOString() : null };
    if (health.state === 'reachable' && expiry) {
      const left = expiry.getTime() - this.now();
      if (left < EXPIRY_WARNING_MS) {
        health.message = `Token expires in ${Math.max(0, Math.ceil(left / DAY_MS))} days; rotate it.`;
      }
    }
    return health;
  }

  private safeExpiry(): Date | null {
    try {
      return this.opts.readExpiry();
    } catch {
      return null; // an unreadable expiry only drops the warning; the probe reports the credential state
    }
  }

  private async probeOnce(): Promise<ProbeOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProbeTimeoutError()), this.opts.cluster.probeTimeoutMs);
    });
    // Started inside a microtask so a synchronous throw is classified, and its late rejection after the
    // timeout already won is swallowed (Node 22 terminates on an unhandled rejection).
    const call = Promise.resolve().then(this.opts.probe);
    call.catch(() => undefined);
    try {
      await Promise.race([call, timeout]);
      return { ok: true };
    } catch (err) {
      return { ok: false, state: classifyProbeError(err) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async check(): Promise<boolean> {
    const outcome = await this.probeOnce();
    const result = nextHealth(this.current, outcome, this.now(), this.opts.cluster);
    this.current = result.health;
    const id = this.opts.cluster.name;
    if (result.recovered) console.log(`[cluster] ${id} reachable again`);
    if (result.transition) {
      console.error(`[cluster] ${id} ${result.health.state}: ${result.health.message ?? ''}`);
      try {
        await this.opts.onTransition(this.health());
      } catch (err) {
        // Never throw out of the gate, and never log the error object (a store error can carry a path).
        console.error(`[cluster] ${id} could not record the reachability change (${err instanceof Error ? err.name : typeof err})`);
      }
    }
    return outcome.ok;
  }
}
