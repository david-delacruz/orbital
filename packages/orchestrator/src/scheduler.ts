import { triggerRun, type RunConfig } from './run.js';

export interface SchedulerHandle { stop: () => void; }

/** Thin wrapper — the exported triggerRun() itself is what's actually unit-tested end to end
 *  (P3.5); this wrapper only proves the interval fires and errors don't escape it, matching
 *  Phase 2's own "thin wrapper, proven by direct invocation" precedent for schedule.ts. */
export function startScheduler(intervalMs: number, config: RunConfig): SchedulerHandle {
  const timer = setInterval(() => {
    triggerRun(config).catch((err) => {
      console.error('[orchestrator] scheduled run failed:', err);
    });
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
