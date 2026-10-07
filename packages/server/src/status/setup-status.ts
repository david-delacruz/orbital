import {
  FAILURE_CAUSE, TICK_ORBITS, type ApiServerStatus, tickFailedCount, type ResourceKey, type TickSummary, type Verdict,
} from '@orbital/core';
import { KUBE_DENIED_PREFIX, computeInvestigationHealth, latestPerOrbit } from '../investigation-health.js';
import {
  INVESTIGATIONS_FAILING_KUBE_DETAIL, NOTHING_FOUND_EMPTY_DETAIL, NOTHING_FOUND_EMPTY_MULTI_DETAIL, NOTHING_FOUND_MULTI_DETAIL,
  NOTHING_FOUND_NO_NAMESPACES_DETAIL, NOTHING_FOUND_PARTIAL_MULTI_DETAIL, RBAC_DENIED_MULTI_DETAIL, SETUP_COPY, fillTemplate, formatResources,
} from './setup-copy.js';

/** What Orbital is doing right now, derived from the orchestrator's tick summaries (ADR 0010).
 *  Every string comes from the fixed templates in setup-copy.ts. */
export const SETUP_STATES = [
  'waiting_for_first_scan', 'kube_api_unreachable', 'rbac_denied', 'model_not_configured', 'model_rejected',
  'model_out_of_credit', 'model_unreachable', 'model_rate_limited', 'daily_cap_reached', 'stale',
  'investigations_failing', 'partially_degraded', 'nothing_found', 'healthy',
] as const;
export type SetupState = (typeof SETUP_STATES)[number];

export interface SetupIssue { state: SetupState; headline: string; detail: string | null }

export type OrbitLabel = 'Workloads' | 'Network' | 'Identity' | 'Posture';
export type OrbitRunStatus = 'pending' | 'ok' | 'partial' | 'failing' | 'paused' | 'stale';

export interface SetupStatus extends SetupIssue {
  issues: SetupIssue[];
  orbits: Array<{ orbit: OrbitLabel; status: OrbitRunStatus; lastTickAt: string | null; attempted: number; failed: number }>;
  checked: {
    /** The single watched namespace; null when the run covers several (see `namespaces`). */
    namespace: string | null;
    /** Namespaces in the watch scope as of the latest aggregated ticks; null for single-namespace ticks. */
    namespaces: number | null;
    orbits: number; checks: number;
    resources: Partial<Record<ResourceKey, number>>; lastCheckedAt: string | null;
  };
  dailyCap: { reached: boolean; resumesAt: string | null };
  generatedAt: string;
}

const ORBIT_LABEL: Record<TickSummary['orbit'], OrbitLabel> = {
  workloads: 'Workloads', network: 'Network', identity: 'Identity', posture: 'Posture',
};

/** Orbits start this far apart (main.ts) and the last one waits for the others' timeouts. */
const ORBIT_STAGGER_MS = 30_000;
const STALE_MARGIN_MS = 120_000;
const INVESTIGATION_TIMEOUT_MS = 120_000; // DEFAULT_INVESTIGATION_TIMEOUT_MS

/** DD9: how long after its last run an orbit may stay silent before it counts as overdue. */
export function orbitStaleThresholdMs(scheduleIntervalMs: number, kinds: number): number {
  return scheduleIntervalMs + kinds * INVESTIGATION_TIMEOUT_MS + 3 * ORBIT_STAGGER_MS + STALE_MARGIN_MS;
}

/** An aggregated multi-namespace tick sums kind-runs over every visited namespace, but a run is bounded by its
 *  wall-clock budget and namespace limit, so its silence allowance must not grow with the namespace count:
 *  count at most 10 namespaces' worth of kinds. */
const MAX_NAMESPACES_FOR_STALENESS = 10;
export function kindsForStaleness(tick: Pick<TickSummary, 'kinds' | 'scope'>): number {
  const visited = tick.scope?.visited ?? 0;
  if (visited <= MAX_NAMESPACES_FOR_STALENESS) return tick.kinds;
  return Math.round((tick.kinds / visited) * MAX_NAMESPACES_FOR_STALENESS);
}

export function isOrbitStale(tick: TickSummary, nowMs: number, scheduleIntervalMs: number): boolean {
  const elapsed = Math.max(0, nowMs - Date.parse(tick.finishedAt)); // a future timestamp clamps to 0
  return elapsed > orbitStaleThresholdMs(scheduleIntervalMs, kindsForStaleness(tick));
}

export function computeOrbitStatuses(
  ticks: readonly TickSummary[], nowMs: number, scheduleIntervalMs: number,
): SetupStatus['orbits'] {
  const latest = new Map(latestPerOrbit(ticks).map((t) => [t.orbit, t]));
  return TICK_ORBITS.map((orbit) => {
    const t = latest.get(orbit);
    if (!t) return { orbit: ORBIT_LABEL[orbit], status: 'pending' as const, lastTickAt: null, attempted: 0, failed: 0 };
    const failed = tickFailedCount(t);
    let status: OrbitRunStatus;
    if (isOrbitStale(t, nowMs, scheduleIntervalMs)) status = 'stale';
    else if (t.dailyCapReached && t.attempted === 0) status = 'paused';
    else if (failed === 0) status = 'ok';
    else if (failed >= t.attempted) status = 'failing';
    else status = 'partial';
    return { orbit: ORBIT_LABEL[orbit], status, lastTickAt: t.finishedAt, attempted: t.attempted, failed };
  });
}

/** The next 00:00 UTC strictly after `iso` (when the daily spend cap rolls over). */
function nextUtcMidnight(iso: string): number {
  const d = new Date(iso);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** Namespaced lists only: cluster roles and bindings exist in every cluster, so counting them
 *  would hide an empty watch namespace. */
const NAMESPACED_KEYS: readonly ResourceKey[] = ['pods', 'deployments', 'events', 'rolebindings', 'roles', 'networkpolicies', 'services'];

const UNRESOLVED_STATUSES = new Set(['Open', 'Investigating']);

export interface DeriveSetupStatusInput {
  verdicts: Verdict[];
  ticks: TickSummary[];
  nowMs: number;
  scheduleIntervalMs: number;
  /** The single statically-configured watch namespace (single mode, or a list of one); null otherwise. */
  namespace: string | null;
  /** The server's own in-pod API-server check (ADR 0012 D3). Only `unreachable` changes the status: it is the
   *  same state as ticks that found the API unreachable, never a second competing one. */
  apiServer?: ApiServerStatus;
}

export function deriveSetupStatus(input: DeriveSetupStatusInput): SetupStatus {
  const { verdicts, ticks, nowMs, scheduleIntervalMs } = input;
  const generatedAt = new Date(nowMs).toISOString();
  const latest = latestPerOrbit(ticks);
  const orbits = computeOrbitStatuses(ticks, nowMs, scheduleIntervalMs);

  const issueOf = (state: SetupState, detail: string | null): SetupIssue => ({
    state, headline: SETUP_COPY[state].headline, detail,
  });
  const toStatus = (issues: SetupIssue[], rest: Omit<SetupStatus, keyof SetupIssue | 'issues' | 'generatedAt'>): SetupStatus => ({
    ...issues[0]!, issues, generatedAt, ...rest,
  });

  const apiUnreachable = input.apiServer?.state === 'unreachable';
  if (latest.length === 0) {
    // Nothing has ticked yet. A blocked API (the orchestrator shares this pod's policy) is the better answer
    // than "waiting", which would otherwise last forever.
    const first = apiUnreachable
      ? issueOf('kube_api_unreachable', SETUP_COPY.kube_api_unreachable.detail)
      : issueOf('waiting_for_first_scan', SETUP_COPY.waiting_for_first_scan.detail);
    return toStatus([first], {
      orbits,
      checked: { namespace: input.namespace, namespaces: null, orbits: 0, checks: 0, resources: {}, lastCheckedAt: null },
      dailyCap: { reached: false, resumesAt: null },
    });
  }

  const health = computeInvestigationHealth(verdicts, nowMs, scheduleIntervalMs, ticks);
  const A = health.attempted ?? 0;
  const F = health.failedLastTick ?? 0;
  const causes = new Set<string>();
  for (const t of latest) for (const f of t.failed) if (f.cause) causes.add(f.cause);
  // Aggregated ticks (several namespaces per run) carry no namespace, only a scope; the count of watched
  // namespaces is the largest total any orbit saw.
  const scoped = latest.filter((t) => t.scope);
  const namespaces = scoped.length > 0 ? Math.max(...scoped.map((t) => t.scope!.total)) : null;
  const namespace = namespaces === null ? (latest[0]!.namespace ?? input.namespace) : namespaces === 1 ? input.namespace : null;
  const multi = namespaces !== null && namespace === null;
  // Any orbit that left namespaces (or kinds, on a budget halt) for a later scan: the text must not say all were checked.
  const partialCoverage = scoped.some((t) => t.scope!.deferred > 0 || t.scope!.budgetHalted === true);
  const lastCheckedAt = latest.map((t) => t.finishedAt).sort().at(-1)!;

  const resources: Partial<Record<ResourceKey, number>> = {};
  for (const t of latest) {
    for (const [key, count] of Object.entries(t.resourcesRead) as Array<[ResourceKey, number]>) {
      resources[key] = Math.max(resources[key] ?? 0, count);
    }
  }

  const capped = latest.filter((t) => t.dailyCapReached);
  const resumesAtMs = capped.length > 0 ? nextUtcMidnight(capped.map((t) => t.finishedAt).sort().at(-1)!) : null;
  const capReached = resumesAtMs !== null && nowMs < resumesAtMs;
  const resumesAt = capReached ? new Date(resumesAtMs).toISOString() : null;

  const issues: SetupIssue[] = [];
  const ns = namespace ?? '';

  if (apiUnreachable || latest.some((t) => t.kubeApi === 'unreachable') || causes.has(FAILURE_CAUSE.kubeUnreachable)) {
    issues.push(issueOf('kube_api_unreachable', SETUP_COPY.kube_api_unreachable.detail));
  }
  const rbacCause =
    [...causes].find((c) => c.startsWith(KUBE_DENIED_PREFIX)) ??
    (causes.has(FAILURE_CAUSE.kubeUnauthorized) ? FAILURE_CAUSE.kubeUnauthorized : undefined);
  if (rbacCause) {
    issues.push(issueOf('rbac_denied', fillTemplate(multi ? RBAC_DENIED_MULTI_DETAIL : SETUP_COPY.rbac_denied.detail, { cause: rbacCause, ns })));
  }
  if (causes.has(FAILURE_CAUSE.noModelKey)) issues.push(issueOf('model_not_configured', SETUP_COPY.model_not_configured.detail));
  if (causes.has(FAILURE_CAUSE.modelCredentials)) issues.push(issueOf('model_rejected', SETUP_COPY.model_rejected.detail));
  if (causes.has(FAILURE_CAUSE.modelBilling)) issues.push(issueOf('model_out_of_credit', SETUP_COPY.model_out_of_credit.detail));
  // Transient model trouble is only a headline problem when most checks are failing; otherwise it
  // is covered by partially_degraded below.
  if (health.failing && causes.has(FAILURE_CAUSE.modelUnreachable)) {
    issues.push(issueOf('model_unreachable', SETUP_COPY.model_unreachable.detail));
  }
  if (health.failing && causes.has(FAILURE_CAUSE.modelRateLimited)) {
    issues.push(issueOf('model_rate_limited', fillTemplate(SETUP_COPY.model_rate_limited.detail, { n: [F, A] })));
  }
  if (capReached) {
    issues.push(issueOf('daily_cap_reached', fillTemplate(SETUP_COPY.daily_cap_reached.detail, { time: resumesAt! })));
  }
  if (orbits.filter((o) => o.status !== 'pending').every((o) => o.status === 'stale')) {
    issues.push(issueOf('stale', fillTemplate(SETUP_COPY.stale.detail, { time: lastCheckedAt })));
  }
  // Failing for a reason nothing above explains (unknown cause, timeouts, a generic read failure).
  if (health.failing && issues.every((i) => i.state === 'daily_cap_reached' || i.state === 'stale')) {
    const unrecognised = latest.some((t) => t.failed.some((f) => !f.cause));
    const kubeRead = !unrecognised && causes.has(FAILURE_CAUSE.kubeReadFailed);
    issues.push(issueOf('investigations_failing', fillTemplate(
      kubeRead ? INVESTIGATIONS_FAILING_KUBE_DETAIL : SETUP_COPY.investigations_failing.detail, { n: [F, A] },
    )));
  }
  if (health.degraded) {
    issues.push(issueOf('partially_degraded', fillTemplate(SETUP_COPY.partially_degraded.detail, { n: [F, A] })));
  }

  if (issues.length === 0 && orbits.some((o) => o.status === 'pending')) {
    // Some orbit has never reported: not an all-clear. Soon after the first report it is still starting;
    // once the first report is older than an orbit may stay silent, an orbit is missing.
    const firstReportMs = Math.min(...ticks.map((t) => Date.parse(t.finishedAt)));
    const kinds = Math.max(...latest.map((t) => kindsForStaleness(t)));
    if (nowMs - firstReportMs > orbitStaleThresholdMs(scheduleIntervalMs, kinds)) {
      issues.push(issueOf('stale', fillTemplate(SETUP_COPY.stale.detail, { time: lastCheckedAt })));
    } else {
      issues.push(issueOf('waiting_for_first_scan', SETUP_COPY.waiting_for_first_scan.detail));
    }
  }

  if (issues.length === 0) {
    const openVerdicts = verdicts.filter((v) => UNRESOLVED_STATUSES.has(v.status)).length;
    const orbitCount = latest.length;
    if (openVerdicts > 0) {
      issues.push(issueOf('healthy', fillTemplate(SETUP_COPY.healthy.detail, { n: [A, orbitCount] })));
    } else {
      const empty = NAMESPACED_KEYS.reduce((n, k) => n + (resources[k] ?? 0), 0) === 0;
      const vars = { ns, resources: formatResources(resources), time: lastCheckedAt };
      let detail: string;
      if (multi && namespaces === 0) detail = NOTHING_FOUND_NO_NAMESPACES_DETAIL;
      else if (multi && partialCoverage) detail = fillTemplate(NOTHING_FOUND_PARTIAL_MULTI_DETAIL, { ...vars, n: [A, orbitCount, namespaces] });
      else if (multi && empty) detail = fillTemplate(NOTHING_FOUND_EMPTY_MULTI_DETAIL, { n: [A, orbitCount, namespaces] });
      else if (multi) detail = fillTemplate(NOTHING_FOUND_MULTI_DETAIL, { ...vars, n: [A, orbitCount, namespaces] });
      else if (empty) detail = fillTemplate(NOTHING_FOUND_EMPTY_DETAIL, { n: [A, orbitCount], ns });
      else detail = fillTemplate(SETUP_COPY.nothing_found.detail, { ...vars, n: [A, orbitCount] });
      issues.push(issueOf('nothing_found', detail));
    }
  }

  // An overdue orchestrator outranks every older cause: those describe the last report, not now.
  issues.sort((a, b) => Number(b.state === 'stale') - Number(a.state === 'stale'));

  return toStatus(issues, {
    orbits,
    checked: { namespace, namespaces, orbits: latest.length, checks: A, resources, lastCheckedAt },
    dailyCap: { reached: capReached, resumesAt },
  });
}
