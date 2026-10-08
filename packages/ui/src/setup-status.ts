/** Mirrors packages/server's SetupStatus (status/setup-status.ts), served on /api/status and inside
 *  the 'orchestrator-health' SSE event. Mirrored by hand: the UI bundle may import only types and
 *  browser-safe modules from @orbital/core (build-browser-safety.spec.ts). */
export const SETUP_STATES = [
  'waiting_for_first_scan', 'kube_api_unreachable', 'rbac_denied', 'model_not_configured', 'model_rejected',
  'model_out_of_credit', 'model_unreachable', 'model_rate_limited', 'daily_cap_reached', 'stale',
  'investigations_failing', 'partially_degraded', 'nothing_found', 'healthy',
] as const;
export type SetupState = (typeof SETUP_STATES)[number];

export interface SetupIssue { state: SetupState; headline: string; detail: string | null }

export interface SetupStatus extends SetupIssue {
  issues: SetupIssue[];
  orbits: Array<{
    orbit: 'Workloads' | 'Network' | 'Identity' | 'Posture';
    status: 'pending' | 'ok' | 'partial' | 'failing' | 'paused' | 'stale';
    lastTickAt: string | null;
    attempted: number;
    failed: number;
  }>;
  checked: {
    namespace: string | null;
    /** Namespaces in the watch scope (aggregated multi-namespace ticks); null for a single namespace. */
    namespaces?: number | null;
    orbits: number; checks: number;
    resources: Record<string, number>; lastCheckedAt: string | null;
  };
  dailyCap: { reached: boolean; resumesAt: string | null };
  generatedAt: string;
}

export function isKnownSetupState(state: unknown): state is SetupState {
  return typeof state === 'string' && (SETUP_STATES as readonly string[]).includes(state);
}
