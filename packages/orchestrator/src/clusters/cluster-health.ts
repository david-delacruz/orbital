import {
  ApiServerTimeoutError, classifyApiServerError, CLUSTER_FAILURE_MESSAGE, CredentialError, describeApiServerError,
  type ClusterFailureState, type ClusterHealth,
} from '@orbital/core';

export { CLUSTER_FAILURE_MESSAGE, type ClusterFailureState };

/** The remote probe timeout. It is the shared API-server check's own timeout error, so the shared classifier
 *  treats it as unreachable without a second vocabulary. */
export class ProbeTimeoutError extends ApiServerTimeoutError {
  constructor() {
    super('remote cluster probe timed out');
    this.name = 'ProbeTimeoutError';
  }
}

const MISSING_FILE_CODES = new Set(['ENOENT', 'EISDIR', 'EACCES']);

function hasMissingFileCode(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; cause?: unknown };
  if (typeof e.code === 'string' && MISSING_FILE_CODES.has(e.code)) return true;
  const cause = e.cause;
  return typeof cause === 'object' && cause !== null
    && typeof (cause as { code?: unknown }).code === 'string'
    && MISSING_FILE_CODES.has((cause as { code: string }).code);
}

/** Maps a failed probe onto a remote cluster state. Built on the shared API-server classifier (ADR 0012: TLS
 *  code families, network codes, fetch-failed wrapping, HTTP status) and refined with what a remote token adds:
 *  a credential that is not mounted or not valid, and 403 (forbidden) kept apart from 401 (unauthorized). */
export function classifyProbeError(err: unknown): ClusterFailureState {
  if (err instanceof CredentialError) return err.state;
  const { status } = describeApiServerError(err);
  if (status === 403) return 'forbidden';
  if (status === 401) return 'unauthorized';
  // client-node reads ca.crt itself, per request: a file that is not mounted surfaces as an fs error.
  if (hasMissingFileCode(err)) return 'credential-missing';
  switch (classifyApiServerError(err)) {
    case 'tls': return 'tls-error';
    case 'unauthorized': return 'unauthorized';
    default: return 'unreachable'; // unreachable, timeout, and anything unrecognised
  }
}

export const BACKOFF_BASE_MS = 30_000;

export interface ClusterHealthIdentity {
  id: string;
  displayName: string;
  namespaces: string[];
}

export function initialClusterHealth(c: ClusterHealthIdentity): ClusterHealth {
  return {
    id: c.id, displayName: c.displayName, kind: 'remote', namespaces: [...c.namespaces], state: 'pending',
    message: null, lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null,
  };
}

export type ProbeOutcome = { ok: true } | { ok: false; state: ClusterFailureState };

export interface NextHealth {
  health: ClusterHealth;
  /** Entered a failing state from pending/reachable, or moved between failing states: one record is written. */
  transition: boolean;
  /** Was failing and probed ok: logged once. */
  recovered: boolean;
}

/** Pure reducer for one probe result. Backoff after the nth consecutive failure is
 *  min(backoffMaxMs, 30 s * 2^(n-1)). */
export function nextHealth(prev: ClusterHealth, outcome: ProbeOutcome, nowMs: number, cfg: { backoffMaxMs: number }): NextHealth {
  const checkedAt = new Date(nowMs).toISOString();
  const wasFailing = prev.consecutiveFailures > 0;
  if (outcome.ok) {
    return {
      health: {
        ...prev, state: 'reachable', message: null, lastCheckedAt: checkedAt, lastOkAt: checkedAt,
        consecutiveFailures: 0, nextAttemptAt: null,
      },
      transition: false,
      recovered: wasFailing,
    };
  }
  const failures = prev.consecutiveFailures + 1;
  const delay = Math.min(cfg.backoffMaxMs, BACKOFF_BASE_MS * 2 ** (failures - 1));
  return {
    health: {
      ...prev, state: outcome.state, message: CLUSTER_FAILURE_MESSAGE[outcome.state], lastCheckedAt: checkedAt,
      consecutiveFailures: failures, nextAttemptAt: new Date(nowMs + delay).toISOString(),
    },
    transition: !wasFailing || prev.state !== outcome.state,
    recovered: false,
  };
}
