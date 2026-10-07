import { LOCAL_CLUSTER_ID, type DailyBudget, type InputGate } from '@orbital/core';
import { triggerRun, type RunConfig, type RunResult } from './run.js';

/** Runs investigations on demand, for the "Scan" buttons.
 *
 *  A scan is the same triggerRun() the scheduler uses, with two differences: it skips the
 *  unchanged-input gate (the user asked, so the model is called), and it is guarded so a button
 *  cannot become a cost leak: one scan at a time, a cooldown after each, and none once the daily
 *  spend cap is reached. It spends model money, so it is never started implicitly.
 *
 *  Scope is an orbit, not a single pod: an investigation reads its slice of the whole namespace.
 *  "Scan this resource" in the UI means "re-run the orbit that covers it". */

export interface ScanTarget {
  orbit: string;
  /** The remote cluster this target runs against; absent = the local cluster (ADR 0013). */
  cluster?: string;
  config: RunConfig;
}

export interface ScanStatus {
  running: boolean;
  orbits: string[];
  /** The cluster of the scan in flight or last finished (absent before the first scan). */
  cluster?: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Investigations that could not run (model unavailable, timeout, budget). A run records these
   *  as results instead of throwing, so without this a scan over a dead model would read as done. */
  investigationsFailed?: number;
  /** Estimated model spend of the last finished scan, from each run's totalCostUsd. */
  estimatedUsd?: number;
  /** Spend recorded against the daily cap so far today (UTC). */
  spentTodayUsd?: number;
  /** The configured daily cap in USD, or null when none is set. */
  dailyCapUsd?: number | null;
  error?: string;
}

export type ScanRequestResult =
  | { accepted: true; orbits: string[]; cluster?: string }
  | { accepted: false; reason: 'busy' | 'cooldown' | 'daily-cap' | 'unknown-orbit' | 'unknown-cluster'; message: string };

export interface ScanServiceOptions {
  targets: ScanTarget[];
  inputGate?: InputGate;
  dailyBudget?: DailyBudget;
  /** The daily cap configured for dailyBudget, reported in status() (DailyBudget does not expose it). */
  dailyCapUsd?: number;
  /** Minimum time between the end of one scan and the start of the next. */
  cooldownMs?: number;
  now?: () => number;
  /** Injectable for tests. */
  run?: (config: RunConfig) => Promise<RunResult>;
}

function targetKey(cluster: string, orbit: string): string {
  return `${cluster}/${orbit}`;
}

export class ScanService {
  /** Keyed `<cluster>/<orbit>`; the local cluster is `local`. */
  private readonly targets: Map<string, RunConfig>;
  private readonly inputGate?: InputGate;
  private readonly dailyBudget?: DailyBudget;
  private readonly dailyCapUsd: number | null;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly run: (config: RunConfig) => Promise<RunResult>;
  private state: ScanStatus = { running: false, orbits: [], startedAt: null, finishedAt: null };
  /** One scan at a time PER CLUSTER, and a cooldown per cluster: a remote scan (minutes, possibly against a slow
   *  remote) never holds the local cluster's slot. `state` reports the most recently started scan. */
  private readonly runningClusters = new Set<string>();
  private readonly finishedAtByCluster = new Map<string, number>();

  constructor(opts: ScanServiceOptions) {
    this.targets = new Map(opts.targets.map((t) => [targetKey(t.cluster ?? LOCAL_CLUSTER_ID, t.orbit), t.config]));
    this.inputGate = opts.inputGate;
    this.dailyBudget = opts.dailyBudget;
    this.dailyCapUsd = opts.dailyCapUsd && opts.dailyCapUsd > 0 ? opts.dailyCapUsd : null;
    this.cooldownMs = opts.cooldownMs ?? 60_000;
    this.now = opts.now ?? Date.now;
    this.run = opts.run ?? triggerRun;
  }

  status(): ScanStatus {
    return { ...this.state, orbits: [...this.state.orbits] };
  }

  /** Validates and starts a scan in the background. Never waits for the investigations: they take
   *  minutes, so the caller polls status() instead. */
  request(orbits?: string[], cluster: string = LOCAL_CLUSTER_ID): ScanRequestResult {
    const known = [...this.targets.keys()].filter((k) => k.startsWith(`${cluster}/`)).map((k) => k.slice(cluster.length + 1));
    if (known.length === 0) {
      return { accepted: false, reason: 'unknown-cluster', message: 'Unknown cluster.' };
    }
    const wanted = orbits && orbits.length > 0 ? orbits : known;
    const unknown = wanted.filter((o) => !this.targets.has(targetKey(cluster, o)));
    if (unknown.length > 0) {
      return { accepted: false, reason: 'unknown-orbit', message: `Unknown orbit: ${unknown.join(', ')}.` };
    }
    if (this.runningClusters.has(cluster)) {
      return { accepted: false, reason: 'busy', message: 'A scan is already running.' };
    }
    const lastFinished = this.finishedAtByCluster.get(cluster);
    const sinceLast = lastFinished !== undefined ? this.now() - lastFinished : Infinity;
    if (sinceLast < this.cooldownMs) {
      const wait = Math.ceil((this.cooldownMs - sinceLast) / 1000);
      return { accepted: false, reason: 'cooldown', message: `Please wait ${wait}s before scanning again.` };
    }
    // The global cap, and for a remote cluster its own cap (its runs carry a composite budget).
    const clusterExhausted = wanted.some((o) => this.targets.get(targetKey(cluster, o))?.dailyBudget?.exhausted());
    if (this.dailyBudget?.exhausted() || clusterExhausted) {
      return {
        accepted: false, reason: 'daily-cap',
        message: 'The daily spend cap has been reached. Scans resume at 00:00 UTC.',
      };
    }

    this.runningClusters.add(cluster);
    this.state = { running: true, orbits: wanted, cluster, startedAt: new Date(this.now()).toISOString(), finishedAt: null };
    const forced = this.inputGate?.forced();
    void Promise.allSettled(wanted.map((o) => this.run({ ...this.targets.get(targetKey(cluster, o))!, inputGate: forced })))
      .then((outcomes) => {
        const failed = outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult | undefined;
        if (failed) console.error('[scan] a scan run failed:', failed.reason);
        const investigationsFailed = outcomes.reduce(
          (n, o) => n + (o.status === 'fulfilled' ? o.value.inconclusive.length : 0), 0);
        const estimatedUsd = Math.round(
          outcomes.reduce((sum, o) => sum + (o.status === 'fulfilled' ? o.value.totalCostUsd ?? 0 : 0), 0) * 1e4,
        ) / 1e4;
        const spentTodayUsd = this.dailyBudget?.spentToday() ?? 0;
        const cap = this.dailyCapUsd === null ? 'no' : `$${this.dailyCapUsd}`;
        console.log(
          `[scan] finished: est. cost $${estimatedUsd.toFixed(4)}, today $${Math.round(spentTodayUsd * 1e4) / 1e4} of ${cap} cap`,
        );
        this.runningClusters.delete(cluster);
        this.finishedAtByCluster.set(cluster, this.now());
        // Another cluster may still be scanning: the status stays "running" until the last one ends.
        if (this.runningClusters.size > 0) return;
        this.state = {
          ...this.state,
          running: false,
          finishedAt: new Date(this.now()).toISOString(),
          investigationsFailed,
          estimatedUsd,
          spentTodayUsd,
          dailyCapUsd: this.dailyCapUsd,
          ...(failed ? { error: 'A scan run failed; see the orchestrator log.' } : {}),
        };
      });
    return { accepted: true, orbits: wanted, ...(cluster === LOCAL_CLUSTER_ID ? {} : { cluster }) };
  }
}
