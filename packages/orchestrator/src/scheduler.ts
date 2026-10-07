import { DEFAULT_INVESTIGATION_TIMEOUT_MS, pruneExpiredSegments } from '@orbital/core';
import { RunSession } from '@ai-craft/agent-observer';
import { triggerRun, type RunConfig } from './run.js';
import { WORKLOADS_ORBIT } from './orbit-registry.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';

export interface SchedulerHandle { stop: () => void; }
export interface RetentionConfig {
  auditLogPath: string;
  maxAgeMs: number;
  /** Minimum wall-clock ms between actual sweep executions (rotateIfExpired + pruneExpiredSegments),
   *  independent of the scheduler's own `intervalMs`. Retention granularity is measured in days, so
   *  sweeping on every tick (default 60s) does unnecessary synchronous full-file I/O against the live
   *  evidence log and every archived segment. Defaults to 0 (no throttle) so existing callers/tests
   *  that rely on a sweep firing every tick keep working unchanged -- opt in via config. */
  minSweepIntervalMs?: number;
}

const DEFAULT_RETENTION: RetentionConfig = {
  auditLogPath: process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
  maxAgeMs: 0, // disabled unless explicitly configured (main.ts computes the real default from ORBITAL_RETENTION_MAX_AGE_DAYS)
};

/** Isolated in its own try/catch, called before triggerRun() each tick so any rotation that
 *  fires lands before this tick's own appendVerdict() calls. Never awaited by the interval
 *  callback itself (matches triggerRun()'s existing fire-and-forget style) -- a slow retention
 *  sweep must not delay the tick's own investigation work.
 *
 *  `sweepState` defaults to a fresh, closure-scoped object per startScheduler() call (see its
 *  construction site below) -- never module-level -- so throttling state never leaks across
 *  separate startScheduler() invocations (e.g. across tests) UNLESS a caller explicitly passes
 *  its own externally-owned sweepState object (see startScheduler()'s own sweepState parameter),
 *  in which case multiple startScheduler() instances share one throttle. */
async function runRetentionSweep(
  config: RunConfig,
  retention: RetentionConfig,
  sweepState: { lastSweepAt: number },
): Promise<void> {
  if (retention.maxAgeMs <= 0) return;
  const minSweepIntervalMs = retention.minSweepIntervalMs ?? 0;
  const now = Date.now();
  if (minSweepIntervalMs > 0 && now - sweepState.lastSweepAt < minSweepIntervalMs) return;
  sweepState.lastSweepAt = now;
  try {
    // config.store: AuditStore — rotateIfExpired is optional on that interface (P5.1), so this
    // type-checks directly with no cast needed once P5.1 lands.
    await config.store.rotateIfExpired?.(retention.maxAgeMs);
    pruneExpiredSegments(retention.auditLogPath, retention.maxAgeMs);
  } catch (err) {
    console.error('[orchestrator] retention sweep failed:', err);
    // Prometheus visibility: reuses the exact instrumentation pattern already established in
    // run.ts (RunSession.error() -> EventBus.publish() -> PrometheusExporter's onEvent(), which
    // increments agent_observer_errors_total + agent_observer_events_total{event_type="error"}) --
    // no new metrics API. config.runObserver is optional (not every caller/test wires one), so
    // this is guarded and must never itself throw.
    if (config.runObserver) {
      new RunSession(config.runObserver.bus, 'orchestrator', null, { runId: 'retention-sweep' }).error(err);
    }
  }
}

const RUN_DEADLINE_MARGIN_MS = 60_000;

/** How long one scheduled run may take before the scheduler gives up on it: the per-run wall-clock budget
 *  (multi-namespace only; the last namespace it starts may still need every kind's full timeout) plus the
 *  investigation timeout for each kind, plus a margin for discovery, delivery and the evidence appends. A run
 *  that is merely slow is nowhere near this; one that never settles is. */
export function runDeadlineMs(config: RunConfig): number {
  const kinds = (config.orbit?.investigationKinds ?? WORKLOADS_ORBIT.investigationKinds).length;
  const perKind = config.investigationTimeoutMs ?? DEFAULT_INVESTIGATION_TIMEOUT_MS;
  return (config.scope?.maxRunMs ?? 0) + kinds * perKind + RUN_DEADLINE_MARGIN_MS;
}

/** Thin wrapper — the exported triggerRun() itself is what's actually unit-tested end to end
 *  (P3.5); this wrapper only proves the interval fires and errors don't escape it, matching
 *  Phase 2's own "thin wrapper, proven by direct invocation" precedent for schedule.ts.
 *
 *  Also touches the heartbeat file (P4.9 REM-FIX HIGH: no liveness signal existed for this
 *  process) once immediately on start — so the Deployment's exec livenessProbe has a fresh
 *  file to check from process start, not just after the first tick fires — and again on
 *  every subsequent tick, independent of triggerRun()'s own success/failure, since the
 *  heartbeat proves the loop is iterating, not that the last run succeeded.
 *
 *  `sweepState` (REM-FIX HIGH, network-orbit): optional, externally-owned retention-sweep
 *  throttle state. Additive -- every existing single-loop caller/test omits it and gets a fresh
 *  `{ lastSweepAt: 0 }` per call, unchanged from before. Callers running MULTIPLE independent
 *  startScheduler() loops in one process against the SAME retention.auditLogPath (e.g. main.ts's
 *  two orbits) should construct ONE sweepState object and pass it to every startScheduler() call
 *  sharing that log, so the real sweep frequency stays at minSweepIntervalMs instead of each loop
 *  throttling only against itself and silently doubling the real sweep rate. */
export function startScheduler(
  intervalMs: number,
  config: RunConfig,
  heartbeatPath: string = process.env.ORBITAL_HEARTBEAT_PATH ?? DEFAULT_HEARTBEAT_PATH,
  retention: RetentionConfig = DEFAULT_RETENTION,
  sweepState: { lastSweepAt: number } = { lastSweepAt: 0 },
): SchedulerHandle {
  touchHeartbeat(heartbeatPath);
  // One run at a time per orbit: a multi-namespace run can outlast the interval, and overlapping runs would
  // multiply API load and spend. The skipped tick is logged; the heartbeat still proves the loop is iterating.
  let inFlight = false;
  // A run that outlives its deadline is abandoned (aborted, and the schedule released so later ticks run again).
  // It may never settle, so the liveness heartbeat stops while ANY abandoned run is unsettled: a process with a
  // leaked, stuck run is then restarted by the liveness probe instead of looking healthy forever.
  let generation = 0;
  let abandonedUnsettled = 0;
  const orbitKind = config.orbit?.kind ?? 'workloads';
  const deadlineMs = runDeadlineMs(config);
  const beat = (): void => { if (abandonedUnsettled === 0) touchHeartbeat(heartbeatPath); };
  const timer = setInterval(() => {
    beat();
    void runRetentionSweep(config, retention, sweepState).catch((err) => {
      console.error('[orchestrator] retention sweep failed:', err);
    });
    if (inFlight) {
      console.log(`[orchestrator] ${orbitKind} run still in progress; skipping this tick`);
      return;
    }
    inFlight = true;
    const mine = ++generation;
    const ac = new AbortController();
    let abandoned = false;
    const deadline = setTimeout(() => {
      if (mine !== generation || !inFlight) return;
      abandoned = true;
      abandonedUnsettled++;
      ac.abort();
      inFlight = false;
      console.error(`[orchestrator] ${orbitKind} run exceeded its deadline; abandoned it and released the schedule`);
    }, deadlineMs);
    deadline.unref?.();
    const runConfig: RunConfig = {
      ...config,
      signal: ac.signal,
      heartbeat: config.heartbeat && (() => { if (abandonedUnsettled === 0) config.heartbeat?.(); }),
    };
    triggerRun(runConfig)
      .catch((err) => {
        if (!abandoned) console.error('[orchestrator] scheduled run failed:', err);
      })
      .finally(() => {
        clearTimeout(deadline);
        if (abandoned) abandonedUnsettled--;
        else if (mine === generation) inFlight = false;
      });
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
