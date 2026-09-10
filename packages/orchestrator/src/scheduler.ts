import { pruneExpiredSegments } from '@orbital/core';
import { triggerRun, type RunConfig } from './run.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';

export interface SchedulerHandle { stop: () => void; }
export interface RetentionConfig { auditLogPath: string; maxAgeMs: number; }

const DEFAULT_RETENTION: RetentionConfig = {
  auditLogPath: process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
  maxAgeMs: 0, // disabled unless explicitly configured (main.ts computes the real default from ORBITAL_RETENTION_MAX_AGE_DAYS)
};

/** Isolated in its own try/catch, called before triggerRun() each tick so any rotation that
 *  fires lands before this tick's own appendVerdict() calls. Never awaited by the interval
 *  callback itself (matches triggerRun()'s existing fire-and-forget style) -- a slow retention
 *  sweep must not delay the tick's own investigation work. */
async function runRetentionSweep(config: RunConfig, retention: RetentionConfig): Promise<void> {
  if (retention.maxAgeMs <= 0) return;
  try {
    // config.store: AuditStore — rotateIfExpired is optional on that interface (P5.1), so this
    // type-checks directly with no cast needed once P5.1 lands.
    await config.store.rotateIfExpired?.(retention.maxAgeMs);
    pruneExpiredSegments(retention.auditLogPath, retention.maxAgeMs);
  } catch (err) {
    console.error('[orchestrator] retention sweep failed:', err);
  }
}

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
  retention: RetentionConfig = DEFAULT_RETENTION,
): SchedulerHandle {
  touchHeartbeat(heartbeatPath);
  const timer = setInterval(() => {
    touchHeartbeat(heartbeatPath);
    void runRetentionSweep(config, retention);
    triggerRun(config).catch((err) => {
      console.error('[orchestrator] scheduled run failed:', err);
    });
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
