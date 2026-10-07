import { describe, test, expect } from 'vitest';
import { FAILURE_CAUSE, kubeDeniedCause, type TickSummary, type Verdict } from '@orbital/core';
import { computeInvestigationHealth } from './investigation-health.js';

const NOW = Date.parse('2026-10-06T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

function at(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function failure(msAgo: number, cause?: string): Verdict {
  const why = cause ? `error (${cause})` : 'error';
  return {
    id: `VRD-inconclusive-${msAgo}-${Math.random()}`, severity: 'LOW', confidence: 0, confidenceRationale: '', status: 'Inconclusive',
    issuedAt: at(msAgo), title: 'Inconclusive: kind', whatHappened: `Investigation "kind" did not complete: ${why}.`,
    timeline: [{ time: at(msAgo), orbit: 'Orchestrator', summary: 'error', detail: '' }],
    evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: { namespace: 'apps' }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
  };
}

function finding(msAgo: number): Verdict {
  return { ...failure(msAgo), status: 'Open', title: 'Real finding', whatHappened: 'x', timeline: [{ time: at(msAgo), orbit: 'Workloads', summary: 's', detail: 'd' }] };
}

describe('computeInvestigationHealth', () => {
  test('a quiet system with no failures is not failing', () => {
    expect(computeInvestigationHealth([], NOW, 15 * MIN, [])).toEqual({
      failing: false, degraded: false, failedInWindow: 0, lastFailureAt: null, cause: null, lastFindingAt: null,
      attempted: null, failedLastTick: null, mode: 'fallback',
    });
  });

  test('a whole tick of failed investigations is reported with its cause and the last real finding', () => {
    const cause = 'the model provider account is out of credit (billing)';
    const verdicts = [
      ...Array.from({ length: 10 }, (_, i) => failure(5 * MIN + i, cause)),
      finding(36 * HOUR),
    ];
    const h = computeInvestigationHealth(verdicts, NOW, 15 * MIN);
    expect(h.failing).toBe(true);
    expect(h.failedInWindow).toBe(10);
    expect(h.cause).toBe(cause);
    expect(h.lastFindingAt).toBe(at(36 * HOUR));
    expect(h.lastFailureAt).toBe(at(5 * MIN));
  });

  test('one or two stray failures (a timeout) do not flip the whole system to failing', () => {
    expect(computeInvestigationHealth([failure(MIN), failure(2 * MIN)], NOW, 15 * MIN).failing).toBe(false);
  });

  test('old failures outside the window do not count', () => {
    const old = Array.from({ length: 10 }, (_, i) => failure(5 * HOUR + i));
    expect(computeInvestigationHealth(old, NOW, 15 * MIN).failing).toBe(false);
  });

  test('fallback (no tick summaries): a newer real finding does NOT clear failing; only the window does', () => {
    const verdicts = [...Array.from({ length: 5 }, (_, i) => failure(30 * MIN + i)), finding(5 * MIN)];
    expect(computeInvestigationHealth(verdicts, NOW, 15 * MIN, []).failing).toBe(true);
  });

  test('a failure with no recognised cause reports a null cause, not a guess', () => {
    const h = computeInvestigationHealth(Array.from({ length: 4 }, (_, i) => failure(MIN + i)), NOW, 15 * MIN);
    expect(h.failing).toBe(true);
    expect(h.cause).toBeNull();
  });

  test('the window scales with a long schedule interval so a slow cadence is not misread', () => {
    const verdicts = Array.from({ length: 5 }, (_, i) => failure(2 * HOUR + i));
    expect(computeInvestigationHealth(verdicts, NOW, 15 * MIN).failing).toBe(false);
    expect(computeInvestigationHealth(verdicts, NOW, 2 * HOUR).failing).toBe(true);
  });
});

/** One orbit's latest tick: `failedCauses` has one entry per failed kind (null = no recognised cause). */
function tick(
  orbit: TickSummary['orbit'], attempted: number, failedCauses: Array<string | null>, finishedMsAgo: number,
  extra: Partial<TickSummary> = {},
): TickSummary {
  return {
    orbit, startedAt: at(finishedMsAgo + 10_000), finishedAt: at(finishedMsAgo), namespace: 'apps',
    kinds: 4, attempted, completed: attempted - failedCauses.length, findings: 0,
    failed: failedCauses.map((cause, i) => ({ kind: `k-${i}`, reason: 'error' as const, cause })),
    kubeApi: 'ok', dailyCapReached: false, resourcesRead: {},
    ...extra,
  };
}

describe('computeInvestigationHealth with tick summaries', () => {
  const denied = kubeDeniedCause('list_pods');
  const nulls = (n: number) => Array.from({ length: n }, () => null);

  test('live regression: 9 of 10 failed in the last tick stays failing even with a real finding issued after the failures', () => {
    const ticks = [
      tick('workloads', 4, nulls(4), MIN),
      tick('network', 2, nulls(2), MIN),
      tick('identity', 2, nulls(2), MIN),
      tick('posture', 2, nulls(1), MIN),
    ];
    const verdicts = [...Array.from({ length: 9 }, (_, i) => failure(MIN + 30 + i)), finding(MIN - 22)];
    const h = computeInvestigationHealth(verdicts, NOW, 15 * MIN, ticks);
    expect(h).toMatchObject({ failing: true, degraded: false, attempted: 10, failedLastTick: 9, mode: 'ticks' });
  });

  test('1 of 10 failed is degraded, not failing', () => {
    const ticks = [
      tick('workloads', 4, nulls(1), MIN), tick('network', 2, [], MIN), tick('identity', 2, [], MIN), tick('posture', 2, [], MIN),
    ];
    expect(computeInvestigationHealth([], NOW, 15 * MIN, ticks)).toMatchObject({ failing: false, degraded: true, attempted: 10, failedLastTick: 1 });
  });

  test('a whole orbit failing (2 of 2) while the rest are fine is failing', () => {
    const ticks = [
      tick('workloads', 4, [], MIN), tick('network', 2, [], MIN), tick('identity', 2, [], MIN), tick('posture', 2, nulls(2), MIN),
    ];
    expect(computeInvestigationHealth([], NOW, 15 * MIN, ticks).failing).toBe(true);
  });

  test('ticks newer than the failures with nothing failed means recovered (tick-based recovery)', () => {
    const verdicts = Array.from({ length: 5 }, (_, i) => failure(30 * MIN + i));
    const ticks = [tick('workloads', 4, [], MIN), tick('network', 2, [], MIN), tick('identity', 2, [], MIN), tick('posture', 2, [], MIN)];
    expect(computeInvestigationHealth(verdicts, NOW, 15 * MIN, ticks)).toMatchObject({ failing: false, degraded: false, failedLastTick: 0 });
  });

  test('only the newest tick per orbit counts', () => {
    const ticks = [tick('workloads', 4, nulls(4), 2 * HOUR), tick('workloads', 4, [], MIN)];
    expect(computeInvestigationHealth([], NOW, 15 * MIN, ticks)).toMatchObject({ failing: false, attempted: 4, failedLastTick: 0 });
  });

  test('a cap-paused tick (attempted 0) is neither failing nor degraded', () => {
    const ticks = [tick('workloads', 0, [], MIN, { dailyCapReached: true })];
    expect(computeInvestigationHealth([], NOW, 15 * MIN, ticks)).toMatchObject({ failing: false, degraded: false, attempted: 0, failedLastTick: 0 });
  });

  test('PP5 exhaustive: failing equals the ratio formula for every combination of 4 orbits (15^4 cases)', () => {
    const ORBITS = ['workloads', 'network', 'identity', 'posture'] as const;
    const combos: Array<{ a: number; f: number }> = [];
    for (let a = 0; a <= 4; a++) for (let f = 0; f <= a; f++) combos.push({ a, f });
    expect(combos).toHaveLength(15);
    let cases = 0;
    for (const o0 of combos) for (const o1 of combos) for (const o2 of combos) for (const o3 of combos) {
      const os = [o0, o1, o2, o3];
      const ticks = os.map((o, i) => tick(ORBITS[i]!, o.a, nulls(o.f), MIN));
      const A = os.reduce((n, o) => n + o.a, 0);
      const F = os.reduce((n, o) => n + o.f, 0);
      const expected = (A > 0 && 2 * F >= A) || os.some((o) => o.a > 0 && o.f === o.a);
      const h = computeInvestigationHealth([], NOW, 15 * MIN, ticks);
      if (h.failing !== expected || h.degraded !== (F > 0 && !expected)) {
        throw new Error(`mismatch for ${JSON.stringify(os)}: failing=${h.failing} expected=${expected}`);
      }
      cases++;
    }
    expect(cases).toBe(50_625);
  });

  test('cause is the most frequent recognised cause among the latest ticks', () => {
    const ticks = [
      tick('workloads', 4, [FAILURE_CAUSE.modelUnreachable, FAILURE_CAUSE.modelUnreachable, FAILURE_CAUSE.modelRateLimited, null], MIN),
    ];
    expect(computeInvestigationHealth([], NOW, 15 * MIN, ticks).cause).toBe(FAILURE_CAUSE.modelUnreachable);
  });

  test('a cause tie is broken by setup-state precedence (Kubernetes before model causes)', () => {
    const ticks = [tick('workloads', 2, [FAILURE_CAUSE.modelBilling, FAILURE_CAUSE.kubeUnreachable], MIN)];
    expect(computeInvestigationHealth([], NOW, 15 * MIN, ticks).cause).toBe(FAILURE_CAUSE.kubeUnreachable);
    const rbac = [tick('workloads', 2, [FAILURE_CAUSE.modelCredentials, denied], MIN)];
    expect(computeInvestigationHealth([], NOW, 15 * MIN, rbac).cause).toBe(denied);
  });

  test('no recognised cause reports null', () => {
    expect(computeInvestigationHealth([], NOW, 15 * MIN, [tick('workloads', 2, nulls(2), MIN)]).cause).toBeNull();
  });
});

describe('computeInvestigationHealth with aggregated multi-namespace ticks (ADR 0011 D9)', () => {
  const agg = (orbit: TickSummary['orbit'], attempted: number, failedCount: number, distinct: number): TickSummary => {
    const { namespace: _ns, ...rest } = tick(orbit, attempted, [], MIN);
    return {
      ...rest, kinds: attempted, attempted, completed: attempted - failedCount, failedCount,
      failed: Array.from({ length: distinct }, (_, i) => ({ kind: `k-${i}`, reason: 'error' as const, cause: null })),
      scope: { mode: 'all', total: 5, visited: 5, billed: 3, deferred: 0 },
    };
  };

  test('failed kind-runs come from failedCount, not from the list of distinct triples', () => {
    // 20 attempted, 12 failed, but only 1 distinct failure triple: the ratio rule must see 12.
    const h = computeInvestigationHealth([], NOW, 15 * MIN, [agg('workloads', 20, 12, 1)]);
    expect(h.failedLastTick).toBe(12);
    expect(h.failing).toBe(true);
  });

  test('a budget-halted aggregated tick (deferred work, no failures) is neither failing nor degraded (D-budget-deferral)', () => {
    const t = agg('workloads', 3, 0, 0);
    const halted: TickSummary = { ...t, scope: { mode: 'all', total: 20, visited: 3, billed: 3, deferred: 17, budgetHalted: true } };
    const h = computeInvestigationHealth([], NOW, 15 * MIN, [halted]);
    expect(h).toMatchObject({ failing: false, degraded: false, failedLastTick: 0, attempted: 3 });
  });

  test('a minority of failures across namespaces is degraded, not failing', () => {
    const h = computeInvestigationHealth([], NOW, 15 * MIN, [agg('workloads', 20, 3, 1)]);
    expect(h.failedLastTick).toBe(3);
    expect(h.failing).toBe(false);
    expect(h.degraded).toBe(true);
  });
});
