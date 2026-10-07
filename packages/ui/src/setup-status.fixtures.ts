import type { SetupState, SetupStatus } from './setup-status.js';

/** Test fixtures for the setup status (shared by the panel and OrbitalView specs). */
export const HEADLINE: Record<SetupState, string> = {
  waiting_for_first_scan: 'Waiting for the first scan',
  kube_api_unreachable: 'Cannot reach the Kubernetes API',
  rbac_denied: 'RBAC denied a read',
  model_not_configured: 'Model not configured',
  model_rejected: 'The model provider rejected the credentials',
  model_out_of_credit: 'The model provider account is out of credit',
  model_unreachable: 'The model endpoint is unreachable',
  model_rate_limited: 'The model provider is rate-limiting Orbital',
  daily_cap_reached: 'Spend cap reached',
  stale: 'No report from the orchestrator',
  investigations_failing: 'Investigations are not completing',
  partially_degraded: 'Some checks did not complete',
  nothing_found: 'Nothing needs your attention',
  healthy: 'Orbital is investigating',
};

export function setupFixture(state: SetupState, over: Partial<SetupStatus> = {}): SetupStatus {
  const headline = HEADLINE[state];
  const detail = `detail for ${state}`;
  return {
    state, headline, detail,
    issues: [{ state, headline, detail }],
    orbits: [
      { orbit: 'Workloads', status: 'ok', lastTickAt: '2026-10-08T09:12:03.000Z', attempted: 4, failed: 0 },
      { orbit: 'Network', status: 'partial', lastTickAt: '2026-10-08T09:12:33.000Z', attempted: 2, failed: 1 },
      { orbit: 'Identity', status: 'failing', lastTickAt: '2026-10-08T09:13:03.000Z', attempted: 2, failed: 2 },
      { orbit: 'Posture', status: 'pending', lastTickAt: null, attempted: 0, failed: 0 },
    ],
    checked: { namespace: 'apps', orbits: 3, checks: 8, resources: { pods: 0, networkpolicies: 1 }, lastCheckedAt: '2026-10-08T09:13:03.000Z' },
    dailyCap: { reached: false, resumesAt: null },
    generatedAt: '2026-10-08T09:14:00.000Z',
    ...over,
  };
}
