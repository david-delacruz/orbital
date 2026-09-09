import { closeSync, existsSync, openSync, utimesSync } from 'node:fs';

/** Default heartbeat path polled by the Deployment's exec-type livenessProbe
 *  (`find $path -mmin -N`, see charts/orbital/templates/deployment.yaml) to detect a
 *  hung-but-not-crashed scheduler loop — the orchestrator has no HTTP surface for an
 *  httpGet probe, so this file's mtime is the only liveness signal available. Override via
 *  ORBITAL_HEARTBEAT_PATH (read by scheduler.ts) for local/dev use. */
export const DEFAULT_HEARTBEAT_PATH = '/tmp/orbital-heartbeat';

/**
 * Updates the heartbeat file's mtime to now, creating it if missing. Called once per
 * scheduler tick (see scheduler.ts) so a genuinely hung process (e.g. blocked forever on a
 * cluster API call) stops refreshing the file — the liveness probe's `-mmin` check goes
 * stale and Kubernetes restarts the container, a signal it would otherwise never get since
 * the process hasn't crashed.
 *
 * Failures to touch the file are logged, not thrown: a write failure (e.g. a read-only
 * /tmp) must not crash a scheduler loop that IS actually alive. The probe still catches a
 * genuinely broken filesystem, because the file simply never refreshes.
 */
export function touchHeartbeat(path: string = DEFAULT_HEARTBEAT_PATH): void {
  try {
    const now = new Date();
    if (existsSync(path)) {
      utimesSync(path, now, now);
    } else {
      closeSync(openSync(path, 'w'));
    }
  } catch (err) {
    console.error(`[orchestrator] failed to touch heartbeat file "${path}":`, err);
  }
}
