import { triggerRun, type RunConfig } from './run.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';

export interface SchedulerHandle { stop: () => void; }

/** Thin wrapper — the exported triggerRun() itself is what's actually unit-tested end to end
 *  (P3.5); this wrapper only proves the interval fires and errors don't escape it, matching
 *  Phase 2's own "thin wrapper, proven by direct invocation" precedent for schedule.ts.
 *
 *  Also touches the heartbeat file (P4.9 REM-FIX HIGH: no liveness signal existed for this
 *  process) once immediately on start — so the Deployment's exec livenessProbe has a fresh
 *  file to check from process start, not just after the first tick fires — and again on
 *  every subsequent tick, independent of triggerRun()'s own success/failure, since the
 *  heartbeat proves the loop is iterating, not that the last run succeeded. */
export function startScheduler(
  intervalMs: number,
  config: RunConfig,
  heartbeatPath: string = process.env.ORBITAL_HEARTBEAT_PATH ?? DEFAULT_HEARTBEAT_PATH,
): SchedulerHandle {
  touchHeartbeat(heartbeatPath);
  const timer = setInterval(() => {
    touchHeartbeat(heartbeatPath);
    triggerRun(config).catch((err) => {
      console.error('[orchestrator] scheduled run failed:', err);
    });
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
