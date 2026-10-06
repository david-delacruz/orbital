import type { Verdict } from '@orbital/core';

/** Whether investigations are actually completing, as opposed to whether the orchestrator is
 *  alive. The two are different: when the model provider ran out of credit, the orchestrator kept
 *  running and writing an `Inconclusive` entry for every failed investigation (about 960 a day),
 *  so the evidence log looked busy, `OrchestratorHealth.degraded` stayed false, and the UI said
 *  "Shield active" while nothing had been investigated for a day and a half. */

export interface InvestigationHealth {
  failing: boolean;
  /** Failed-investigation records inside the window. */
  failedInWindow: number;
  lastFailureAt: string | null;
  /** The classified cause carried on the failure record, or null when none was recognised. */
  cause: string | null;
  /** When the last real (non-failure) verdict was issued: how long Orbital has been blind. */
  lastFindingAt: string | null;
}

/** Fewer than this many failure records in the window is treated as stray (one timeout), not as
 *  the pipeline being down. A single tick fans out one record per investigation kind, so a real
 *  outage produces several at once. */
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

export function computeInvestigationHealth(
  verdicts: Verdict[],
  nowMs: number,
  scheduleIntervalMs: number,
): InvestigationHealth {
  const windowMs = Math.max(MIN_WINDOW_MS, WINDOW_INTERVALS * scheduleIntervalMs);
  const failures = verdicts.filter(isFailureRecord);
  const real = verdicts.filter((v) => !isFailureRecord(v));

  const newest = (list: Verdict[]) =>
    list.reduce<Verdict | undefined>((best, v) => (!best || v.issuedAt > best.issuedAt ? v : best), undefined);

  const lastFailure = newest(failures);
  const lastFinding = newest(real);
  const inWindow = failures.filter((v) => nowMs - new Date(v.issuedAt).getTime() <= windowMs);
  const recovered = Boolean(lastFinding && lastFailure && lastFinding.issuedAt > lastFailure.issuedAt);

  return {
    failing: inWindow.length >= FAILING_THRESHOLD && !recovered,
    failedInWindow: inWindow.length,
    lastFailureAt: lastFailure?.issuedAt ?? null,
    cause: lastFailure ? causeOf(lastFailure) : null,
    lastFindingAt: lastFinding?.issuedAt ?? null,
  };
}
