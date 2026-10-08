import { z } from 'zod';

/** The cluster Orbital runs in (ADR 0013). A verdict or tick without `cluster` belongs to it. */
export const LOCAL_CLUSTER_ID = 'local';
export const ClusterIdSchema = z.string().regex(/^[a-z0-9]([-a-z0-9]{0,30}[a-z0-9])?$/);
export function clusterOf(record: { cluster?: string }): string {
  return record.cluster ?? LOCAL_CLUSTER_ID;
}
export const CLUSTER_HEALTH_STATES = [
  'local', 'pending', 'unknown', 'reachable', 'unreachable', 'unauthorized', 'forbidden',
  'tls-error', 'credential-missing', 'credential-invalid',
] as const;
export type ClusterHealthState = (typeof CLUSTER_HEALTH_STATES)[number];
/** Interface only (first-run UX is another plan). Never carries a credential or a raw error. */
export interface ClusterHealth {
  id: string;
  displayName: string;
  kind: 'in-cluster' | 'remote';
  namespaces: string[];
  state: ClusterHealthState;
  /** Fixed sentence per state (see orchestrator cluster-health.ts); null when healthy. */
  message: string | null;
  lastCheckedAt: string | null;
  lastOkAt: string | null;
  consecutiveFailures: number;
  nextAttemptAt: string | null;
  tokenExpiresAt: string | null;
}

/** The states a failing remote probe can land in. */
export type ClusterFailureState = Extract<
  ClusterHealthState,
  'unreachable' | 'unauthorized' | 'forbidden' | 'tls-error' | 'credential-missing' | 'credential-invalid'
>;

/** One fixed sentence per failing state. Never error text: a client or provider error can carry endpoints,
 *  paths or key fragments, so only these strings ever reach a verdict record, a log line or the API. The
 *  orchestrator writes them; the server re-derives them from the state instead of trusting a reply. */
export const CLUSTER_FAILURE_MESSAGE: Record<ClusterFailureState, string> = {
  unreachable: 'No answer from the API server (network path, firewall, or Tailscale ACL).',
  'tls-error': 'TLS verification failed: wrong ca.crt, or the server address is not in the certificate (set tlsServerName or add --tls-san).',
  unauthorized: 'The API server rejected the token (expired or revoked); rotate it.',
  forbidden: 'The token is valid but cannot read the watched namespace; apply the RoleBinding.',
  'credential-missing': 'No token or ca.crt is mounted; create the Secret named in existingSecret.',
  'credential-invalid': 'The mounted token is not a valid token; recreate the Secret.',
};
