import { describe, expect, test } from 'vitest';
import {
  ALL_FAILURE_CAUSES, FAILURE_CAUSE, kubeDeniedCause, type ApiServerStatus, type TickSummary, type Verdict,
} from '@orbital/core';
import { SETUP_TEMPLATE_REGEXES } from './setup-copy.js';
import {
  SETUP_STATES, computeOrbitStatuses, deriveSetupStatus, isOrbitStale, orbitStaleThresholdMs,
  type SetupState, type SetupStatus,
} from './setup-status.js';

const NOW = Date.parse('2026-10-06T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const INTERVAL = 15 * MIN;
const NS = 'firstrun-apps';
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function tk(
  orbit: TickSummary['orbit'], attempted: number, failedCauses: Array<string | null>, msAgo = MIN,
  extra: Partial<TickSummary> = {},
): TickSummary {
  return {
    orbit, startedAt: at(msAgo + 10_000), finishedAt: at(msAgo), namespace: NS,
    kinds: 4, attempted, completed: attempted - failedCauses.length, findings: 0,
    failed: failedCauses.map((cause, i) => ({ kind: `k-${i}`, reason: 'error' as const, cause })),
    kubeApi: 'ok', dailyCapReached: false, resourcesRead: {},
    ...extra,
  };
}

/** All four orbits healthy; the network orbit read one NetworkPolicy. */
function allOk(msAgo = MIN, resources: TickSummary['resourcesRead'] = { pods: 0, networkpolicies: 1 }): TickSummary[] {
  return [
    tk('workloads', 4, [], msAgo, { resourcesRead: resources }),
    tk('network', 2, [], msAgo),
    tk('identity', 2, [], msAgo),
    tk('posture', 2, [], msAgo),
  ];
}

function allFailing(cause: string | null, msAgo = MIN, over: Partial<TickSummary> = {}): TickSummary[] {
  return [
    tk('workloads', 4, [cause, cause, cause, cause], msAgo, over),
    tk('network', 2, [cause, cause], msAgo, over),
    tk('identity', 2, [cause, cause], msAgo, over),
    tk('posture', 2, [cause, cause], msAgo, over),
  ];
}

function openVerdict(): Verdict {
  return {
    id: 'VRD-1', severity: 'HIGH', confidence: 1, confidenceRationale: '', status: 'Open', issuedAt: at(MIN),
    title: 'A finding', whatHappened: 'x', timeline: [], evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: { namespace: NS }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
  };
}

const derive = (ticks: TickSummary[], verdicts: Verdict[] = [], nowMs = NOW): SetupStatus =>
  deriveSetupStatus({ verdicts, ticks, nowMs, scheduleIntervalMs: INTERVAL, namespace: NS });

describe('computeOrbitStatuses', () => {
  const statusOf = (ticks: TickSummary[], orbit: string, nowMs = NOW) =>
    computeOrbitStatuses(ticks, nowMs, INTERVAL).find((o) => o.orbit === orbit)!;

  test('lists the four orbits in a fixed order, pending until they have ticked', () => {
    const rows = computeOrbitStatuses([], NOW, INTERVAL);
    expect(rows.map((r) => [r.orbit, r.status, r.lastTickAt])).toEqual([
      ['Workloads', 'pending', null], ['Network', 'pending', null], ['Identity', 'pending', null], ['Posture', 'pending', null],
    ]);
  });

  test('ok, partial, failing and paused follow the latest tick', () => {
    expect(statusOf([tk('workloads', 4, [])], 'Workloads')).toMatchObject({ status: 'ok', attempted: 4, failed: 0 });
    expect(statusOf([tk('workloads', 4, [null])], 'Workloads')).toMatchObject({ status: 'partial', attempted: 4, failed: 1 });
    expect(statusOf([tk('workloads', 4, [null, null, null, null])], 'Workloads')).toMatchObject({ status: 'failing', failed: 4 });
    expect(statusOf([tk('workloads', 0, [], MIN, { dailyCapReached: true })], 'Workloads')).toMatchObject({ status: 'paused', attempted: 0 });
  });

  test('uses only the newest tick of an orbit', () => {
    const ticks = [tk('workloads', 4, [null, null, null, null], 2 * HOUR), tk('workloads', 4, [], MIN)];
    expect(statusOf(ticks, 'Workloads', NOW).status).toBe('ok');
  });

  test('stale boundary: exactly at interval + kinds * 120 s + 90 s + 120 s is fresh, one ms later is stale', () => {
    const threshold = INTERVAL + 4 * 120_000 + 3 * 30_000 + 120_000;
    expect(orbitStaleThresholdMs(INTERVAL, 4)).toBe(threshold);
    const t = tk('workloads', 4, [], threshold);
    expect(isOrbitStale(t, NOW, INTERVAL)).toBe(false);
    expect(isOrbitStale(tk('workloads', 4, [], threshold + 1), NOW, INTERVAL)).toBe(true);
    expect(statusOf([tk('workloads', 4, [], threshold + 1)], 'Workloads').status).toBe('stale');
  });

  test('a tick finished in the future (clock skew) is never stale (E19)', () => {
    expect(isOrbitStale(tk('workloads', 4, [], -5 * HOUR), NOW, INTERVAL)).toBe(false);
  });
});

describe('deriveSetupStatus: one test per state', () => {
  test('waiting_for_first_scan: no ticks, even with verdicts from before the upgrade (E1, E2)', () => {
    expect(derive([]).state).toBe('waiting_for_first_scan');
    expect(derive([], [openVerdict()]).state).toBe('waiting_for_first_scan');
    expect(derive([]).checked).toMatchObject({ orbits: 0, checks: 0, lastCheckedAt: null });
  });

  test('kube_api_unreachable: a latest tick found the API unreachable', () => {
    const s = derive(allFailing(FAILURE_CAUSE.kubeUnreachable, MIN, { kubeApi: 'unreachable' }));
    expect(s.state).toBe('kube_api_unreachable');
    expect(s.detail).toContain('network.apiServer.cidrs');
    expect(s.detail).not.toContain('kubernetesServiceCIDR');
  });

  test('rbac_denied: names the denied verb and resource and the namespace (E9)', () => {
    const ticks = [...allOk().slice(0, 3), tk('posture', 2, [kubeDeniedCause('list_pods'), null])];
    const s = derive(ticks);
    expect(s.state).toBe('rbac_denied');
    expect(s.detail).toContain('the Kubernetes API denied list pods (RBAC)');
    expect(s.detail).toContain(NS);
  });

  test('rbac_denied also covers a rejected service account token', () => {
    expect(derive(allFailing(FAILURE_CAUSE.kubeUnauthorized)).state).toBe('rbac_denied');
  });

  test('model_not_configured, model_rejected, model_out_of_credit', () => {
    expect(derive(allFailing(FAILURE_CAUSE.noModelKey)).state).toBe('model_not_configured');
    expect(derive(allFailing(FAILURE_CAUSE.noModelKey)).detail).toContain('models.byo.existingSecret');
    expect(derive(allFailing(FAILURE_CAUSE.modelCredentials)).state).toBe('model_rejected');
    expect(derive(allFailing(FAILURE_CAUSE.modelBilling)).state).toBe('model_out_of_credit');
  });

  test('a model setup cause on a single check is reported even when the rest is fine (any occurrence)', () => {
    const ticks = [tk('workloads', 4, [FAILURE_CAUSE.modelCredentials]), ...allOk().slice(1)];
    const s = derive(ticks);
    expect(s.state).toBe('model_rejected');
    expect(s.issues.map((i) => i.state)).toEqual(['model_rejected', 'partially_degraded']);
  });

  test('model_unreachable and model_rate_limited only when failing, otherwise partially_degraded', () => {
    expect(derive(allFailing(FAILURE_CAUSE.modelUnreachable)).state).toBe('model_unreachable');
    expect(derive(allFailing(FAILURE_CAUSE.modelRateLimited)).state).toBe('model_rate_limited');
    const one = [tk('workloads', 4, [FAILURE_CAUSE.modelUnreachable]), ...allOk().slice(1)];
    expect(derive(one).state).toBe('partially_degraded');
    const oneRate = [tk('workloads', 4, [FAILURE_CAUSE.modelRateLimited]), ...allOk().slice(1)];
    expect(derive(oneRate).state).toBe('partially_degraded');
  });

  test('daily_cap_reached until the next 00:00 UTC, and not after it', () => {
    const ticks = allOk().map((t) => ({ ...t, attempted: 0, completed: 0, dailyCapReached: true }));
    const s = derive(ticks);
    expect(s.state).toBe('daily_cap_reached');
    expect(s.dailyCap).toEqual({ reached: true, resumesAt: '2026-10-07T00:00:00.000Z' });
    expect(s.detail).toContain('2026-10-07T00:00:00.000Z');
    const resumes = Date.parse('2026-10-07T00:00:00.000Z');
    expect(derive(ticks, [], resumes - 1).dailyCap.reached).toBe(true);
    const after = derive(ticks, [], resumes + 1);
    expect(after.dailyCap).toEqual({ reached: false, resumesAt: null });
    expect(after.state).not.toBe('daily_cap_reached');
  });

  test('stale: every orbit that has ticked is overdue', () => {
    const s = derive(allOk(3 * HOUR));
    expect(s.state).toBe('stale');
    expect(s.detail).toContain(at(3 * HOUR));
    expect(s.orbits.every((o) => o.status === 'stale')).toBe(true);
  });

  test('one orbit overdue while another is fresh is not stale', () => {
    const ticks = [tk('workloads', 4, [], 3 * HOUR), ...allOk().slice(1)];
    expect(derive(ticks).state).toBe('nothing_found');
  });

  test('investigations_failing: failing with no recognised cause', () => {
    const s = derive(allFailing(null));
    expect(s.state).toBe('investigations_failing');
    expect(s.detail).toContain('10 of 10');
  });

  test('partially_degraded: a few checks did not complete', () => {
    const s = derive([tk('workloads', 4, [null]), ...allOk().slice(1)]);
    expect(s.state).toBe('partially_degraded');
    expect(s.detail).toContain('1 of 10');
  });

  test('nothing_found: all ok and no open verdicts, saying what was checked', () => {
    const s = derive(allOk());
    expect(s.state).toBe('nothing_found');
    expect(s.headline).toBe('Nothing needs your attention');
    expect(s.detail).toBe(
      `Nothing found after 10 checks by 4 orbits in namespace ${NS}: read 0 pods, 1 network policies. Last checked at ${at(MIN)}.`,
    );
    expect(s.checked).toEqual({
      namespace: NS, namespaces: null, orbits: 4, checks: 10, resources: { pods: 0, networkpolicies: 1 }, lastCheckedAt: at(MIN),
    });
    expect(s.orbits.map((o) => o.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  test('healthy: all ok with open verdicts', () => {
    const s = derive(allOk(), [openVerdict()]);
    expect(s.state).toBe('healthy');
    expect(s.detail).toBe('10 checks in the last scan by 4 orbits.');
  });

  test('an empty watch namespace gets the empty-namespace detail (E14)', () => {
    const s = derive(allOk(MIN, {}));
    expect(s.state).toBe('nothing_found');
    expect(s.detail).toContain(`namespace ${NS} has no objects Orbital can read`);
    expect(s.detail).toContain('namespace.watch');
  });

  test('cluster-scoped lists (always non-empty) do not hide an empty namespace', () => {
    const s = derive(allOk(MIN, { pods: 0, clusterroles: 60, clusterrolebindings: 40 }));
    expect(s.detail).toContain('has no objects Orbital can read');
  });
});

describe('deriveSetupStatus: precedence and orbit pending', () => {
  test('E8: an unreachable API wins over a missing model key and both are listed', () => {
    const ticks = [
      tk('workloads', 4, [FAILURE_CAUSE.kubeUnreachable, FAILURE_CAUSE.kubeUnreachable, FAILURE_CAUSE.noModelKey, FAILURE_CAUSE.noModelKey], MIN, { kubeApi: 'unreachable' }),
    ];
    const s = derive(ticks);
    expect(s.state).toBe('kube_api_unreachable');
    const states = s.issues.map((i) => i.state);
    expect(states).toContain('kube_api_unreachable');
    expect(states).toContain('model_not_configured');
    expect(s.issues[0]).toMatchObject({ state: s.state, headline: s.headline, detail: s.detail });
  });

  test('E3: orbits that have not ticked are pending and the primary is never the all-clear while any is pending', () => {
    const s = derive([tk('workloads', 4, [])]);
    expect(s.orbits.map((o) => o.status)).toEqual(['ok', 'pending', 'pending', 'pending']);
    expect(s.state).toBe('waiting_for_first_scan'); // F5: three orbits never reported, so not the all-clear
    expect(s.checked.orbits).toBe(1);
  });

  test('every state is reachable and listed in SETUP_STATES', () => {
    expect([...SETUP_STATES]).toEqual([
      'waiting_for_first_scan', 'kube_api_unreachable', 'rbac_denied', 'model_not_configured', 'model_rejected',
      'model_out_of_credit', 'model_unreachable', 'model_rate_limited', 'daily_cap_reached', 'stale',
      'investigations_failing', 'partially_degraded', 'nothing_found', 'healthy',
    ]);
  });
});

describe('PP4: every output string is a known template', () => {
  function scenarios(): SetupStatus[] {
    const out: SetupStatus[] = [];
    out.push(derive([]));
    out.push(derive(allOk()), derive(allOk(), [openVerdict()]), derive(allOk(MIN, {})), derive(allOk(3 * HOUR)));
    out.push(derive(allOk().map((t) => ({ ...t, attempted: 0, completed: 0, dailyCapReached: true }))));
    out.push(derive(allOk(MIN, { pods: 3, deployments: 2, events: 1, rolebindings: 1, clusterrolebindings: 9, roles: 1, clusterroles: 70, networkpolicies: 2, services: 4 })));
    for (const cause of ALL_FAILURE_CAUSES) {
      out.push(derive(allFailing(cause)));
      out.push(derive([tk('workloads', 4, [cause]), ...allOk().slice(1)]));
      out.push(derive(allFailing(cause, MIN, { kubeApi: 'unreachable' })));
    }
    out.push(derive(allFailing(null)), derive([tk('workloads', 4, [null]), ...allOk().slice(1)]));
    return out;
  }

  test('every state is produced by at least one scenario', () => {
    const seen = new Set<SetupState>();
    for (const s of scenarios()) for (const i of s.issues) seen.add(i.state);
    expect([...seen].sort()).toEqual([...SETUP_STATES].sort());
  });

  test('headline, detail and every issue string match a template after substituting only fixed placeholders', () => {
    const matchesTemplate = (text: string) => SETUP_TEMPLATE_REGEXES.some((re) => re.test(text));
    let checked = 0;
    for (const s of scenarios()) {
      const strings = [s.headline, s.detail, ...s.issues.flatMap((i) => [i.headline, i.detail])];
      for (const text of strings) {
        if (text === null) continue;
        if (!matchesTemplate(text)) throw new Error(`not a known template: ${JSON.stringify(text)}`);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  test('a string that is not a template does not match (the regexes are anchored)', () => {
    const matchesTemplate = (text: string) => SETUP_TEMPLATE_REGEXES.some((re) => re.test(text));
    expect(matchesTemplate('Waiting for the first scan and also user "x" cannot list pods')).toBe(false);
    expect(matchesTemplate('RBAC denied a read')).toBe(true);
  });
});

describe('stale wins as the primary state (F2)', () => {
  const rbac = kubeDeniedCause('list_pods');

  test('every ticked orbit overdue plus an old RBAC cause: primary is stale, the cause stays in issues', () => {
    const s = derive(allFailing(rbac, 3 * HOUR));
    expect(s.state).toBe('stale');
    expect(s.headline).toBe('No report from the orchestrator');
    expect(s.issues.map((i) => i.state)).toContain('rbac_denied');
    expect(s.issues[0]!.state).toBe('stale');
  });

  test('every ticked orbit overdue on the same UTC day as a spend cap: primary is stale, the cap stays in issues', () => {
    const capped = allOk(3 * HOUR).map((t) => ({ ...t, attempted: 0, completed: 0, dailyCapReached: true }));
    const s = derive(capped);
    expect(s.state).toBe('stale');
    expect(s.issues.map((i) => i.state)).toEqual(expect.arrayContaining(['stale', 'daily_cap_reached']));
  });

  test('a fresh RBAC denial is still primary when no orbit is overdue', () => {
    expect(derive(allFailing(rbac)).state).toBe('rbac_denied');
  });
});

describe('orbits that never reported (F5)', () => {
  test('one orbit ticked and three still pending shortly after: waiting_for_first_scan, never nothing_found', () => {
    const s = derive([tk('workloads', 4, [], MIN, { resourcesRead: { pods: 0, networkpolicies: 1 } })]);
    expect(s.state).toBe('waiting_for_first_scan');
    expect(s.state).not.toBe('nothing_found');
  });

  test('three orbits still pending long after the first report: stale, never nothing_found', () => {
    const wl = tk('workloads', 4, [], MIN, { resourcesRead: { pods: 0, networkpolicies: 1 } });
    const old = tk('workloads', 4, [], orbitStaleThresholdMs(INTERVAL, 4) + 5 * MIN, { resourcesRead: { pods: 0 } });
    const s = derive([old, wl]);
    expect(s.state).toBe('stale');
    expect(s.orbits.filter((o) => o.status === 'pending')).toHaveLength(3);
  });

  test('all four orbits reported: nothing_found as before', () => {
    expect(derive(allOk()).state).toBe('nothing_found');
  });
});

describe('investigations_failing wording (F6)', () => {
  test('a recognised Kubernetes read failure does not claim the cause was not recognised', () => {
    const s = derive(allFailing(FAILURE_CAUSE.kubeReadFailed));
    expect(s.state).toBe('investigations_failing');
    expect(s.detail).not.toContain('not recognised');
    expect(s.detail).toContain('Kubernetes API read');
  });

  test('an unknown cause still says it was not recognised', () => {
    expect(derive(allFailing(null)).detail).toContain('not recognised');
  });
});

describe('computeOrbitStatuses with aggregated multi-namespace ticks (ADR 0011 D9)', () => {
  test('failed counts come from failedCount and the orbit is partial when only some kind-runs failed', () => {
    const { namespace: _ns, ...base } = tk('workloads', 20, [], MIN);
    const aggregated: TickSummary = {
      ...base, kinds: 20, attempted: 20, completed: 17, failedCount: 3,
      failed: [{ kind: 'k-0', reason: 'error', cause: null }],
      scope: { mode: 'all', total: 5, visited: 5, billed: 2, deferred: 0 },
    };
    const w = computeOrbitStatuses([aggregated], NOW, INTERVAL).find((o) => o.orbit === 'Workloads')!;
    expect(w).toMatchObject({ status: 'partial', attempted: 20, failed: 3 });
  });
});

describe('status text for aggregated multi-namespace ticks (ADR 0011 D9)', () => {
  /** An aggregated tick has no namespace, only counts of the namespaces the run covered. */
  function agg(
    orbit: TickSummary['orbit'], attempted: number, msAgo = MIN, extra: Partial<TickSummary> = {},
    scope: NonNullable<TickSummary['scope']> = { mode: 'all', total: 3, visited: 3, billed: 1, deferred: 0 },
  ): TickSummary {
    const { namespace: _ns, ...base } = tk(orbit, attempted, [], msAgo);
    return { ...base, scope, ...extra };
  }
  const aggOk = (msAgo = MIN, resources: TickSummary['resourcesRead'] = { pods: 6, deployments: 3, networkpolicies: 1 }): TickSummary[] => [
    agg('workloads', 12, msAgo, { resourcesRead: resources }), agg('network', 6, msAgo), agg('identity', 6, msAgo), agg('posture', 6, msAgo),
  ];
  const deriveAgg = (ticks: TickSummary[], verdicts: Verdict[] = []) =>
    deriveSetupStatus({ verdicts, ticks, nowMs: NOW, scheduleIntervalMs: INTERVAL, namespace: null });

  test('nothing_found names the number of watched namespaces instead of a namespace', () => {
    const s = deriveAgg(aggOk());
    expect(s.state).toBe('nothing_found');
    expect(s.detail).toBe(
      `Nothing found after 30 checks by 4 orbits in the 3 watched namespaces: read 6 pods, 3 deployments, 1 network policies. Last checked at ${at(MIN)}.`,
    );
    expect(s.checked).toMatchObject({ namespace: null, namespaces: 3, orbits: 4, checks: 30 });
  });

  test('the namespace count is the largest scope total over the latest ticks, deferred namespaces included', () => {
    const ticks = aggOk();
    ticks[1] = agg('network', 6, MIN, {}, { mode: 'all', total: 50, visited: 10, billed: 10, deferred: 40 });
    expect(deriveAgg(ticks).checked.namespaces).toBe(50);
  });

  test('an empty watch scope reads as a scope problem, not as nothing found in a namespace', () => {
    const empty = { mode: 'all' as const, total: 0, visited: 0, billed: 0, deferred: 0 };
    const ticks = ['workloads', 'network', 'identity', 'posture'].map((o) =>
      agg(o as TickSummary['orbit'], 0, MIN, { kinds: 0, completed: 0, resourcesRead: {} }, empty));
    const s = deriveAgg(ticks);
    expect(s.state).toBe('nothing_found');
    expect(s.detail).toContain('No namespace matches the watch scope');
    expect(s.detail).toContain('watch.namespaceSelector');
    expect(s.checked.namespaces).toBe(0);
  });

  test('watched namespaces without readable objects get the empty detail without a namespace name', () => {
    const s = deriveAgg(aggOk(MIN, {}));
    expect(s.state).toBe('nothing_found');
    expect(s.detail).toContain('the 3 watched namespaces have no objects Orbital can read');
    expect(s.detail).toContain('watch.exclude');
  });

  describe('budget deferral (ADR 0011 D-budget-deferral)', () => {
    const halted = { mode: 'all' as const, total: 20, visited: 3, billed: 3, deferred: 17, budgetHalted: true as const };
    const haltedTicks = (scope: NonNullable<TickSummary['scope']> = halted) =>
      aggOk().map((t) => ({ ...t, scope, failed: [], failedCount: 0 }));

    test('a budget deferral is not a failure: no failing, no partially_degraded, orbits ok', () => {
      const s = deriveAgg(haltedTicks());
      expect(s.state).toBe('nothing_found');
      expect(s.issues.map((i) => i.state)).toEqual(['nothing_found']);
      expect(s.orbits.map((o) => o.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
    });

    test('nothing_found does not claim every namespace was checked while some were deferred', () => {
      const s = deriveAgg(haltedTicks());
      expect(s.detail).toBe(
        `Nothing found yet after 30 checks by 4 orbits: the last scan covered part of the 20 watched namespaces and the rest follow on the next scans. Read 6 pods, 3 deployments, 1 network policies. Last checked at ${at(MIN)}.`,
      );
      expect(s.detail).not.toContain('in the 20 watched namespaces');
    });

    test('a deferral by count alone (maxNamespacesPerRun, deferred > 0) also gets the partial wording', () => {
      const s = deriveAgg(haltedTicks({ mode: 'all', total: 50, visited: 10, billed: 10, deferred: 40 }));
      expect(s.detail).toContain('covered part of the 50 watched namespaces');
    });

    test('a budget halt in the last namespace (deferred 0) is still partial coverage', () => {
      const s = deriveAgg(haltedTicks({ mode: 'all', total: 3, visited: 3, billed: 3, deferred: 0, budgetHalted: true }));
      expect(s.detail).toContain('covered part of the 3 watched namespaces');
    });

    test('empty readable objects with a deferral does not claim the namespaces have no objects', () => {
      const ticks = haltedTicks().map((t) => ({ ...t, resourcesRead: {} }));
      expect(deriveAgg(ticks).detail).not.toContain('have no objects');
    });

    test('with findings open the status stays healthy', () => {
      expect(deriveAgg(haltedTicks(), [openVerdict()]).state).toBe('healthy');
    });

    test('PP4: the partial sentence is a known fixed template and carries no namespace text', () => {
      const s = deriveAgg(haltedTicks());
      expect(SETUP_TEMPLATE_REGEXES.some((re) => re.test(s.detail!))).toBe(true);
    });
  });

  test('rbac_denied does not name a single namespace', () => {
    const rbac = kubeDeniedCause('list_pods');
    const failing = ['workloads', 'network', 'identity', 'posture'].map((o) =>
      agg(o as TickSummary['orbit'], 4, MIN, {
        failedCount: 4, completed: 0, failed: [{ kind: 'k', reason: 'error', cause: rbac }],
      }));
    const s = deriveAgg(failing);
    expect(s.state).toBe('rbac_denied');
    expect(s.detail).toContain(rbac);
    expect(s.detail).toContain('every watched namespace');
    expect(s.detail).not.toMatch(/namespace\s+\.|namespace  /);
  });

  test('one watched namespace with a known name still reads as before', () => {
    const one = { mode: 'list' as const, total: 1, visited: 1, billed: 0, deferred: 0 };
    const ticks = aggOk().map((t) => ({ ...t, scope: one }));
    const s = deriveSetupStatus({ verdicts: [], ticks, nowMs: NOW, scheduleIntervalMs: INTERVAL, namespace: 'team-a' });
    expect(s.detail).toContain('in namespace team-a:');
    expect(s.checked).toMatchObject({ namespace: 'team-a', namespaces: 1 });
  });

  test('legacy single-namespace ticks keep checked.namespaces null', () => {
    expect(derive(allOk()).checked.namespaces).toBeNull();
  });

  test('waiting_for_first_scan carries the configured namespace and no count', () => {
    const s = deriveSetupStatus({ verdicts: [], ticks: [], nowMs: NOW, scheduleIntervalMs: INTERVAL, namespace: null });
    expect(s.checked).toMatchObject({ namespace: null, namespaces: null });
  });

  test('PP4/PP12: every aggregated-scenario string is a fixed template; a canary namespace name from env never reaches the text', () => {
    const matchesTemplate = (text: string) => SETUP_TEMPLATE_REGEXES.some((re) => re.test(text));
    const empty = { mode: 'selector' as const, total: 0, visited: 0, billed: 0, deferred: 0 };
    const emptyTicks = ['workloads', 'network', 'identity', 'posture'].map((o) =>
      agg(o as TickSummary['orbit'], 0, MIN, { kinds: 0, completed: 0, resourcesRead: {} }, empty));
    const all: SetupStatus[] = [
      deriveAgg(aggOk()), deriveAgg(aggOk(MIN, {})), deriveAgg(emptyTicks), deriveAgg(aggOk(), [openVerdict()]),
      deriveAgg(aggOk(3 * HOUR)),
    ];
    for (const cause of ALL_FAILURE_CAUSES) {
      all.push(deriveAgg(['workloads', 'network', 'identity', 'posture'].map((o) =>
        agg(o as TickSummary['orbit'], 4, MIN, { failedCount: 4, completed: 0, failed: [{ kind: 'k', reason: 'error', cause }] }))));
    }
    for (const s of all) {
      for (const text of [s.headline, s.detail, ...s.issues.flatMap((i) => [i.headline, i.detail])]) {
        if (text !== null && !matchesTemplate(text)) throw new Error(`not a known template: ${JSON.stringify(text)}`);
      }
      expect(JSON.stringify(s)).not.toContain('CANARY');
    }
  });
});

describe('the in-pod API-server check feeds the same kube_api_unreachable state (ADR 0012 D3)', () => {
  const api = (state: ApiServerStatus['state']): ApiServerStatus => ({ state, checkedAt: at(MIN), hint: state === 'ok' ? null : 'HINT' });
  const withApi = (ticks: TickSummary[], state: ApiServerStatus['state'], verdicts: Verdict[] = []) =>
    deriveSetupStatus({ verdicts, ticks, nowMs: NOW, scheduleIntervalMs: INTERVAL, namespace: NS, apiServer: api(state) });

  test('an unreachable API reported by the server wins even when the latest ticks look healthy', () => {
    const s = withApi(allOk(), 'unreachable');
    expect(s.state).toBe('kube_api_unreachable');
    expect(s.headline).toBe('Cannot reach the Kubernetes API');
    expect(s.issues.map((i) => i.state)).toContain('kube_api_unreachable');
  });

  test('with no tick yet (the orchestrator is blocked too) it is not hidden behind waiting_for_first_scan', () => {
    const s = withApi([], 'unreachable');
    expect(s.state).toBe('kube_api_unreachable');
    expect(s.orbits.every((o) => o.status === 'pending')).toBe(true);
  });

  test('the same state appears once when the ticks already said so', () => {
    const s = withApi(allFailing(FAILURE_CAUSE.kubeUnreachable, MIN, { kubeApi: 'unreachable' }), 'unreachable');
    expect(s.issues.filter((i) => i.state === 'kube_api_unreachable')).toHaveLength(1);
  });

  test.each(['ok', 'pending', 'not-in-cluster', 'unauthorized', 'tls', 'error'] as const)('state %s changes nothing', (state) => {
    expect(withApi(allOk(), state)).toEqual(derive(allOk()));
    expect(withApi([], state).state).toBe('waiting_for_first_scan');
  });

  test('the status carries only fixed sentences: the hint (CIDRs, host) stays out of it', () => {
    const s = withApi(allOk(), 'unreachable');
    expect(JSON.stringify(s)).not.toContain('HINT');
    const matches = (text: string) => SETUP_TEMPLATE_REGEXES.some((re) => re.test(text));
    for (const t of [s.headline, s.detail, ...s.issues.flatMap((i) => [i.headline, i.detail])]) if (t !== null) expect(matches(t)).toBe(true);
  });
});

describe('the stale threshold does not grow with the number of namespaces (review fix)', () => {
  const aggTick = (kinds: number, visited: number, msAgo: number): TickSummary => {
    const { namespace: _ns, ...base } = tk('workloads', kinds, [], msAgo);
    return { ...base, kinds, scope: { mode: 'all', total: visited, visited, billed: 1, deferred: 0 } };
  };

  test('kinds scale by at most 10 namespaces: 100 namespaces of 8 kinds count as 80 kinds, not 800', () => {
    const now = NOW;
    const justUnder = orbitStaleThresholdMs(INTERVAL, 80) - MIN;
    const justOver = orbitStaleThresholdMs(INTERVAL, 80) + MIN;
    expect(isOrbitStale(aggTick(800, 100, justUnder), now, INTERVAL)).toBe(false);
    expect(isOrbitStale(aggTick(800, 100, justOver), now, INTERVAL)).toBe(true);
  });

  test('up to 10 namespaces nothing changes', () => {
    const edge = orbitStaleThresholdMs(INTERVAL, 80);
    expect(isOrbitStale(aggTick(80, 10, edge - MIN), NOW, INTERVAL)).toBe(false);
    expect(isOrbitStale(aggTick(80, 10, edge + MIN), NOW, INTERVAL)).toBe(true);
  });

  test('a legacy tick (no scope) is unchanged', () => {
    const t = tk('workloads', 4, [], orbitStaleThresholdMs(INTERVAL, 4) + MIN);
    expect(isOrbitStale(t, NOW, INTERVAL)).toBe(true);
  });

  test('a zero-visited aggregated tick falls back to its kinds', () => {
    expect(isOrbitStale(aggTick(0, 0, orbitStaleThresholdMs(INTERVAL, 0) + MIN), NOW, INTERVAL)).toBe(true);
  });
});
