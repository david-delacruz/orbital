import type { ClusterHealth, Verdict } from '@orbital/core';
import type { FeedbackEntry, FeedbackRating } from '@orbital/core/verdict';
import { CLUSTER_HEALTH_STATES, ClusterIdSchema } from '@orbital/core/verdict';

export async function fetchVerdicts(): Promise<Verdict[]> {
  const res = await fetch('/api/verdicts');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export interface ClusterMeta {
  clusterName?: string;
  flavour?: string;
  nodes?: number;
  /** Whether the remediation executor is installed; absent means unknown (treated as disabled). */
  remediation?: { enabled: boolean };
}

/** Cluster identity for the header (packages/server GET /api/meta). Never throws: an
 *  unreachable or malformed response yields an empty object so the header omits what is unknown. */
export async function fetchMeta(): Promise<ClusterMeta> {
  try {
    const res = await fetch('/api/meta');
    if (!res.ok) return {};
    const body = (await res.json()) as ClusterMeta;
    const meta: ClusterMeta = {};
    if (typeof body.clusterName === 'string' && body.clusterName) meta.clusterName = body.clusterName;
    if (typeof body.flavour === 'string' && body.flavour) meta.flavour = body.flavour;
    if (typeof body.nodes === 'number' && body.nodes > 0) meta.nodes = body.nodes;
    if (body.remediation && typeof body.remediation === 'object') {
      meta.remediation = { enabled: body.remediation.enabled === true };
    }
    return meta;
  } catch {
    return {};
  }
}

/** One cluster as the control room lists it (packages/server GET /api/clusters). `message` is a fixed sentence
 *  chosen by the server from the state; the UI shows it as is and never builds text from cluster data. */
export type ClusterSummary = Pick<
  ClusterHealth,
  'id' | 'displayName' | 'kind' | 'state' | 'namespaces' | 'message' | 'lastCheckedAt' | 'lastOkAt' | 'consecutiveFailures' | 'nextAttemptAt' | 'tokenExpiresAt'
> & {
  /** Set on the local entry when the `clusters:` values could not be read: remote clusters are then not loaded.
   *  A fixed sentence from the server. */
  configError?: string;
};

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The clusters to show. Never throws: a failed or malformed answer is an empty list, which the UI treats as a
 *  single-cluster install (no switcher), and entries that are not well formed are dropped. */
export async function fetchClusters(): Promise<ClusterSummary[]> {
  try {
    const res = await fetch('/api/clusters');
    if (!res.ok) return [];
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return [];
    const out: ClusterSummary[] = [];
    for (const raw of body) {
      if (typeof raw !== 'object' || raw === null) continue;
      const c = raw as Record<string, unknown>;
      const id = c.id;
      if (typeof id !== 'string' || (id !== 'local' && !ClusterIdSchema.safeParse(id).success)) continue;
      if (typeof c.state !== 'string' || !(CLUSTER_HEALTH_STATES as readonly string[]).includes(c.state)) continue;
      if (c.kind !== 'remote' && c.kind !== 'in-cluster') continue;
      out.push({
        id,
        displayName: typeof c.displayName === 'string' && c.displayName ? c.displayName : id,
        kind: c.kind,
        state: c.state as ClusterSummary['state'],
        namespaces: Array.isArray(c.namespaces) ? c.namespaces.filter((n): n is string => typeof n === 'string') : [],
        message: str(c.message),
        lastCheckedAt: str(c.lastCheckedAt),
        lastOkAt: str(c.lastOkAt),
        consecutiveFailures: typeof c.consecutiveFailures === 'number' ? c.consecutiveFailures : 0,
        nextAttemptAt: str(c.nextAttemptAt),
        tokenExpiresAt: str(c.tokenExpiresAt),
        ...(typeof c.configError === 'string' && c.configError ? { configError: c.configError } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export interface PodInfo {
  name: string;
  phase: string;
  ready: string;
  restarts: number;
  workload?: string;
  /** ReplicaSet, StatefulSet, Job, ... Job-owned pods are runs of a (Cron)Job. */
  ownerKind?: string;
  node?: string;
  image?: string;
  startedAt?: string;
  problem?: string;
}

export interface DeploymentInfo {
  name: string;
  desired: number;
  ready: number;
  image?: string;
  problem?: string;
}

export interface ServiceInfo {
  name: string;
  type: string;
  ports: string[];
  exposed: boolean;
}

/** Live cluster inventory (packages/server GET /api/resources). */
export interface Inventory {
  namespace: string;
  fetchedAt: string;
  pods: PodInfo[];
  deployments: DeploymentInfo[];
  services: ServiceInfo[];
}

export const API_SERVER_STATES = ['pending', 'ok', 'unreachable', 'unauthorized', 'tls', 'error', 'not-in-cluster'] as const;
export interface ApiServerHealth {
  state: (typeof API_SERVER_STATES)[number];
  checkedAt: string | null;
  hint: string | null;
}

/** The in-pod API-server check from /health (ADR 0012 D3). `/health` always answers 200, so an unreachable API
 *  shows up here, not as an HTTP error. Never throws: `undefined` means /health could not be read; `{}` means it
 *  answered without a usable apiServer field (an older server). */
export async function fetchHealth(): Promise<{ apiServer?: ApiServerHealth } | undefined> {
  try {
    const res = await fetch('/health');
    if (!res.ok) return undefined;
    const body = (await res.json()) as { apiServer?: Partial<ApiServerHealth> };
    const a = body.apiServer;
    if (!a || !(API_SERVER_STATES as readonly unknown[]).includes(a.state)) return {};
    return {
      apiServer: {
        state: a.state as ApiServerHealth['state'],
        checkedAt: typeof a.checkedAt === 'string' ? a.checkedAt : null,
        hint: typeof a.hint === 'string' ? a.hint : null,
      },
    };
  } catch {
    return undefined;
  }
}

/** What Orbital watches (packages/server GET /api/scope): the mode and the namespaces resolved now. */
export interface WatchScopeInfo {
  mode: string;
  namespaces: string[];
  /** Set by the server when `namespaces` is only the first part of a longer list; `total` is the real count. */
  truncated?: true;
  total?: number;
}

/** Never throws; `undefined` when the server could not answer. */
export async function fetchScope(cluster?: string): Promise<WatchScopeInfo | undefined> {
  try {
    const res = await fetch(cluster && cluster !== 'local' ? `/api/scope?cluster=${encodeURIComponent(cluster)}` : '/api/scope');
    if (!res.ok) return undefined;
    const body = (await res.json()) as Partial<WatchScopeInfo>;
    if (typeof body.mode !== 'string' || !Array.isArray(body.namespaces)) return undefined;
    const namespaces = body.namespaces.filter((n): n is string => typeof n === 'string');
    const truncated = body.truncated === true && typeof body.total === 'number';
    return { mode: body.mode, namespaces, ...(truncated ? { truncated: true as const, total: body.total } : {}) };
  } catch {
    return undefined;
  }
}

/** Resolves to the inventory of `namespace` (default: the first namespace in scope), or `undefined` when
 *  the server could not read the cluster or the namespace is outside the watch scope. */
/** Why the last inventory read for a cluster failed: the remote did not answer in time (the server's 504
 *  `cluster-timeout`), or anything else. Kept beside fetchInventory so its return type stays `Inventory | undefined`. */
export type InventoryFailure = 'timeout' | 'unavailable';
const inventoryFailures = new Map<string, InventoryFailure>();

export function inventoryFailure(cluster?: string): InventoryFailure | undefined {
  return inventoryFailures.get(cluster || 'local');
}

export async function fetchInventory(namespace?: string, cluster?: string): Promise<Inventory | undefined> {
  const key = cluster || 'local';
  try {
    const params = new URLSearchParams();
    if (namespace) params.set('namespace', namespace);
    if (cluster && cluster !== 'local') params.set('cluster', cluster);
    const query = params.toString();
    const res = await fetch(query ? `/api/resources?${query}` : '/api/resources');
    if (!res.ok) {
      const body: unknown = await res.json().catch(() => undefined);
      const code = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
      inventoryFailures.set(key, res.status === 504 && code === 'cluster-timeout' ? 'timeout' : 'unavailable');
      return undefined;
    }
    inventoryFailures.delete(key);
    return (await res.json()) as Inventory;
  } catch {
    inventoryFailures.set(key, 'unavailable');
    return undefined;
  }
}

export interface LiveCheck {
  evidenceId: string;
  source: string;
  ref: string;
  state: 'found' | 'not-found' | 'unsupported' | 'error';
  facts: string[];
  drift: string[];
}

export interface LiveCheckResult {
  verdictId: string;
  checkedAt: string;
  results: LiveCheck[];
}

/** Re-reads the live state of a verdict's evidence (packages/server GET /api/verdicts/:id/live).
 *  Never throws: `undefined` means the check could not be run. */
export async function fetchLiveCheck(id: string): Promise<LiveCheckResult | undefined> {
  try {
    const res = await fetch(`/api/verdicts/${encodeURIComponent(id)}/live`);
    if (!res.ok) return undefined;
    return (await res.json()) as LiveCheckResult;
  } catch {
    return undefined;
  }
}

export interface ScanStatus {
  running: boolean;
  orbits: string[];
  startedAt: string | null;
  finishedAt: string | null;
  /** Investigations that could not run (model unavailable, timeout, budget). */
  investigationsFailed?: number;
  error?: string;
}

/** Starts an on-demand scan of the given orbits (all when omitted): packages/server POST /api/scan.
 *  Never throws. A refusal (one already running, cooldown, daily spend cap) comes back as a
 *  message meant for a person; a transport failure gets a generic one. */
export async function requestScan(orbits?: string[], cluster?: string): Promise<{ ok: true; orbits: string[] } | { ok: false; message: string }> {
  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(orbits ? { orbits } : {}), ...(cluster && cluster !== 'local' ? { cluster } : {}) }),
    });
    const body = (await res.json().catch(() => ({}))) as { orbits?: string[]; message?: string };
    if (res.status === 202) return { ok: true, orbits: body.orbits ?? [] };
    if (typeof body.message === 'string') return { ok: false, message: body.message };
    return { ok: false, message: 'Could not start a scan: the Orbital orchestrator is not reachable.' };
  } catch {
    return { ok: false, message: 'Could not start a scan: the Orbital server is not reachable.' };
  }
}

/** Progress of the current or last scan (packages/server GET /api/scan); undefined if unreachable. */
export async function fetchScanStatus(): Promise<ScanStatus | undefined> {
  try {
    const res = await fetch('/api/scan');
    if (!res.ok) return undefined;
    return (await res.json()) as ScanStatus;
  } catch {
    return undefined;
  }
}

export async function fetchVerdictById(id: string): Promise<Verdict | undefined> {
  const res = await fetch(`/api/verdicts/${id}`);
  if (!res.ok) return undefined;
  return res.json();
}

/** Kicks off the approval-lifecycle flow for a verdict's `remediationAction` -- proxied by
 *  `server` into `remediation-executor` (packages/server/src/verdicts/apply.controller.ts).
 *  Mirrors `respondToApplyApproval()`'s convention below: returns `{error}` (parsed from the
 *  response body) on a non-2xx status -- e.g. a 502 carrying a structured `{error, detail}`
 *  body -- so the caller can distinguish that from `undefined` on a hard network-level failure
 *  (fetch itself rejecting). Never throws. */
export async function applyVerdict(
  id: string,
): Promise<{ approvalId: string; confirmationCode: string } | { error: string } | undefined> {
  let res: Response;
  try {
    res = await fetch(`/api/verdicts/${id}/apply`, { method: 'POST' });
  } catch {
    return undefined;
  }
  let body: { error?: string; approvalId?: string; confirmationCode?: string };
  try {
    body = await res.json();
  } catch {
    // REM-FIX cycle 9, Fix 2 (HIGH): an infrastructure-level 502/503/504 in front of `server`
    // commonly returns an HTML error page or a truncated body, not {error} JSON -- treat a
    // parse failure the same as the network-failure-equivalent `undefined`, matching this
    // function's own "never throws" doc-comment contract.
    return undefined;
  }
  if (!res.ok) return { error: body.error! };
  return body as { approvalId: string; confirmationCode: string };
}

/** Mirrors the Slack/webhook approval-response request shape
 *  (packages/server/src/approvals/approvals.controller.ts's `POST /api/approvals/:id/respond`).
 *  Kept even though nothing in this UI calls it yet -- the UI's own resolution path is
 *  deliberately token-free and uses `respondToApplyApproval` below instead. */
export async function respondToApproval(
  id: string,
  token: string,
  outcome: 'approve' | 'reject',
): Promise<{ ok: true } | undefined> {
  let res: Response;
  try {
    res = await fetch(`/api/approvals/${id}/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, outcome }),
    });
  } catch {
    return undefined;
  }
  if (!res.ok) return undefined;
  return res.json();
}

/** Resolves a pending apply-approval from the UI, token-free -- the `confirmationCode` returned
 *  by `applyVerdict()`'s original response proves the caller made that original request
 *  (packages/server/src/verdicts/apply.controller.ts's `POST /api/verdicts/:id/apply/respond`).
 *  Never a `callbackToken`: token custody lives entirely inside `remediation-executor`. Returns
 *  `{error}` (parsed from the response body) on a non-2xx status so the UI can distinguish
 *  "already resolved" (409) from an invalid/stale code (403) from a hard failure (undefined, on
 *  a network-level fetch rejection). */
export async function respondToApplyApproval(
  verdictId: string,
  approvalId: string,
  outcome: 'approve' | 'reject',
  confirmationCode: string,
): Promise<{ accepted: true } | { error: string } | undefined> {
  let res: Response;
  try {
    res = await fetch(`/api/verdicts/${verdictId}/apply/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId, outcome, confirmationCode }),
    });
  } catch {
    return undefined;
  }
  let body: { error?: string; accepted?: true };
  try {
    body = await res.json();
  } catch {
    // REM-FIX cycle 9, Fix 2 (HIGH): see matching comment in applyVerdict() above -- same
    // "never throws" contract applies here.
    return undefined;
  }
  if (!res.ok) return { error: body.error! };
  return body as { accepted: true };
}

export type { FeedbackEntry, FeedbackRating };

/** The current rating of one verdict (packages/server GET /api/feedback, ADR 0019); undefined if none or unreachable. */
export async function fetchFeedbackFor(verdictId: string): Promise<FeedbackEntry | undefined> {
  try {
    const res = await fetch('/api/feedback');
    if (!res.ok) return undefined;
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return undefined;
    return (body as FeedbackEntry[]).find((e) => e && e.verdictId === verdictId);
  } catch {
    return undefined;
  }
}

/** Rate a verdict. Never throws; the message on failure is a fixed sentence for people. */
export async function sendFeedback(
  verdictId: string,
  rating: FeedbackRating,
  note?: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdictId, rating, ...(note && note.trim() ? { note: note.trim() } : {}) }),
    });
    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: 'Feedback needs the control-room login (server.readAuth), which this install does not have.' };
    }
    return { ok: false, message: 'Could not save the feedback: the Orbital orchestrator is not reachable.' };
  } catch {
    return { ok: false, message: 'Could not save the feedback: the Orbital server is not reachable.' };
  }
}

/** Where the browser downloads every rating as one JSON file to send to the Orbital team. */
export const FEEDBACK_EXPORT_URL = '/api/feedback/export';
