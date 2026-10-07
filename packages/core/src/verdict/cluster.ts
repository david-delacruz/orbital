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
