import { FAILURE_CAUSE, tickFailedCount, type TickSummary, type Verdict } from '@orbital/core';

/** Whether investigations are actually completing, as opposed to whether the orchestrator is
 *  alive. The two are different: when the model provider ran out of credit, the orchestrator kept
 *  running and writing an `Inconclusive` entry for every failed investigation (about 960 a day),
 *  so the evidence log looked busy, `OrchestratorHealth.degraded` stayed false, and the UI said
 *  "Shield active" while nothing had been investigated for a day and a half.
 *
 *  The rule reads the orchestrator's own tick summaries (what each orbit attempted and what did
 *  not complete in its latest run), so one success can never hide failures (ADR 0010 D7). Logs
 *  written before tick summaries existed fall back to counting failure records in a window. */

export interface InvestigationHealth {
  failing: boolean;
  /** Some checks did not complete in the latest runs, but not enough to call the pipeline failing. */
  degraded: boolean;
  /** Failed-investigation records inside the window (fallback mode), or the checks that did not
   *  complete in the latest runs (tick mode). */
  failedInWindow: number;
  lastFailureAt: string | null;
  /** The classified cause, or null when none was recognised. */
  cause: string | null;
  /** When the last real (non-failure) verdict was issued: how long Orbital has been blind. */
  lastFindingAt: string | null;
  /** Checks attempted across each orbit's latest run (null in fallback mode). */
  attempted: number | null;
  /** Of those, how many did not complete (null in fallback mode). */
  failedLastTick: number | null;
  mode: 'ticks' | 'fallback';
}

/** Fallback only: fewer failure records than this in the window is stray (one timeout). */
const FAILING_THRESHOLD = 3;
const MIN_WINDOW_MS = 60 * 60_000;
const WINDOW_INTERVALS = 3;

function isFailureRecord(v: Verdict): boolean {
  return v.status === 'Inconclusive' && v.timeline[0]?.orbit === 'Orchestrator';
}

/** The orchestrator writes `... did not complete: error (<cause>).` */
function causeOf(v: Verdict): string | null {
  const m = /did not complete: [a-z]+ \((.+)\)\.$/.exec(v.whatHappened);
  return m ? m[1] : null;
}

/** The newest tick of each orbit. */
export function latestPerOrbit(ticks: readonly TickSummary[]): TickSummary[] {
  const latest = new Map<TickSummary['orbit'], TickSummary>();
  for (const t of ticks) {
    const best = latest.get(t.orbit);
    if (!best || t.finishedAt > best.finishedAt) latest.set(t.orbit, t);
  }
  return [...latest.values()];
}

export const KUBE_DENIED_PREFIX = 'the Kubernetes API denied';

/** Lower ranks win a tie, mirroring the setup-state precedence (Kubernetes, then model setup,
 *  then transient model trouble, then the rest). */
export function causeRank(cause: string): number {
  if (cause === FAILURE_CAUSE.kubeUnreachable) return 0;
  if (cause.startsWith(KUBE_DENIED_PREFIX) || cause === FAILURE_CAUSE.kubeUnauthorized) return 1;
  const order: string[] = [
    FAILURE_CAUSE.noModelKey, FAILURE_CAUSE.modelCredentials, FAILURE_CAUSE.modelBilling,
    FAILURE_CAUSE.modelUnreachable, FAILURE_CAUSE.modelRateLimited, FAILURE_CAUSE.dailyCap, FAILURE_CAUSE.kubeReadFailed,
  ];
  const i = order.indexOf(cause);
  return 2 + (i === -1 ? order.length : i);
}

/** Most frequent recognised cause; ties go to the lower precedence rank. */
function dominantCause(latest: readonly TickSummary[]): string | null {
  const counts = new Map<string, number>();
  for (const t of latest) for (const f of t.failed) if (f.cause) counts.set(f.cause, (counts.get(f.cause) ?? 0) + 1);
  let best: string | null = null;
  for (const [cause, n] of counts) {
    if (best === null) { best = cause; continue; }
    const bestN = counts.get(best)!;
    if (n > bestN || (n === bestN && causeRank(cause) < causeRank(best))) best = cause;
  }
  return best;
}

export function computeInvestigationHealth(
  verdicts: Verdict[],
  nowMs: number,
  scheduleIntervalMs: number,
  ticks: TickSummary[] = [],
): InvestigationHealth {
  const failures = verdicts.filter(isFailureRecord);
  const real = verdicts.filter((v) => !isFailureRecord(v));

  const newest = (list: Verdict[]) =>
    list.reduce<Verdict | undefined>((best, v) => (!best || v.issuedAt > best.issuedAt ? v : best), undefined);

  const lastFailure = newest(failures);
  const lastFinding = newest(real);
  const common = {
    lastFailureAt: lastFailure?.issuedAt ?? null,
    lastFindingAt: lastFinding?.issuedAt ?? null,
  };

  const latest = latestPerOrbit(ticks);
  if (latest.length > 0) {
    // DD8: a ratio over each orbit's latest run. An orbit with every attempted check failing is
    // failing on its own, so one healthy orbit cannot average it away.
    const A = latest.reduce((n, t) => n + t.attempted, 0);
    const F = latest.reduce((n, t) => n + tickFailedCount(t), 0);
    const failing = (A > 0 && 2 * F >= A) || latest.some((t) => t.attempted > 0 && tickFailedCount(t) === t.attempted);
    return {
      failing,
      degraded: F > 0 && !failing,
      failedInWindow: F,
      cause: dominantCause(latest),
      attempted: A,
      failedLastTick: F,
      mode: 'ticks',
      ...common,
    };
  }

  // Fallback (no tick summaries yet, e.g. a log written before the upgrade): no recovery shortcut.
  // A newer real finding does not prove the failures stopped, which is how 9 failures hid behind 1 success.
  const windowMs = Math.max(MIN_WINDOW_MS, WINDOW_INTERVALS * scheduleIntervalMs);
  const inWindow = failures.filter((v) => nowMs - new Date(v.issuedAt).getTime() <= windowMs);
  return {
    failing: inWindow.length >= FAILING_THRESHOLD,
    degraded: false,
    failedInWindow: inWindow.length,
    cause: lastFailure ? causeOf(lastFailure) : null,
    attempted: null,
    failedLastTick: null,
    mode: 'fallback',
    ...common,
  };
}
