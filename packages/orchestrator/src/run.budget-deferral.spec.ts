import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  BudgetGate, DailyBudget, ToolRegistry, createRunObserver, parseTickSummaryFromEntry, appendVerdict,
  type AuditEntry, type AuditEntryInput, type AuditStore, type RunObserver, type TickSummary, type Verdict,
} from '@orbital/core';
import { triggerRun, type RunConfig } from './run.js';
import { RotationStore } from './scope/rotation-store.js';
import { fakeLLMClient } from './test-helpers.js';

// ADR 0011 D-budget-deferral: in multi-namespace mode a per-run budget halt is a normal deferral.
// It appends nothing, delivers nothing, logs one fixed line and shows up only as counts in the tick.

const KINDS = ['kind-a', 'kind-b'] as const;
const MODEL = 'stub-model';
const CAP = 5 / (4 * 4); // chart default: maxUsdPerRun 5 shared as maxUsdPerDay/(4 ticks x 4 orbits)

function usageCosting(usd: number) {
  const g = new BudgetGate({ model: MODEL });
  g.recordUsage({ inputTokens: 1_000_000, outputTokens: 0 });
  return { inputTokens: Math.round((usd / g.estimatedUsd()) * 1_000_000), outputTokens: 0 };
}

const nsNames = (n: number) => Array.from({ length: n }, (_, i) => `ns-${String(i + 1).padStart(2, '0')}`);

/** In-memory AuditStore: records every append so tests can assert what was (not) written. */
function memoryStore() {
  const entries: AuditEntry[] = [];
  const store: AuditStore = {
    append: async (e: AuditEntryInput) => {
      const entry = { ...e, seq: entries.length, hash: `h${entries.length}`, prevHash: 'p' } as AuditEntry;
      entries.push(entry);
      return entry;
    },
    read: async function* () { for (const e of entries) yield e; },
    verifyChain: async () => ({ valid: true }),
  } as AuditStore;
  return { store, entries };
}

describe('multi-namespace per-run budget halt is a deferral (ADR 0011 D-budget-deferral)', () => {
  let observer: RunObserver;
  beforeAll(() => { observer = createRunObserver({ port: 0 }); });
  afterEach(() => { vi.restoreAllMocks(); });

  function harness(opts: {
    namespaces: string[];
    callUsd: number;
    maxUsdPerRun?: number;
    maxNamespacesPerRun?: number;
    multi?: boolean;
    rotation?: RotationStore;
    over?: Partial<RunConfig>;
  }) {
    const { store, entries } = memoryStore();
    const deliveries: string[] = [];
    const fetchImpl = (async (_url: unknown, init?: { body?: string }) => {
      deliveries.push((JSON.parse(init!.body!) as Verdict).id);
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const marked: string[] = [];
    const rotation = opts.rotation ?? new RotationStore();
    const client = fakeLLMClient(usageCosting(opts.callUsd), MODEL);
    const config: RunConfig = {
      namespace: 'legacy-ns', store,
      registry: new ToolRegistry([{ name: 'list_pods', description: 'x', execute: async () => '{"pods":[]}' }]),
      runObserver: observer, triageClient: client, verdictClient: client,
      maxUsdPerRun: opts.maxUsdPerRun ?? CAP,
      webhook: { url: 'http://hook.invalid/x', fetchImpl },
      recordTickSummary: true,
      ...(opts.multi === false ? {} : {
        scope: {
          mode: 'all' as const,
          resolve: async () => opts.namespaces,
          rotation: {
            order: (o: string, ns: string[]) => rotation.order(o, ns),
            markVisited: (o: string, ns: string) => { marked.push(ns); rotation.markVisited(o, ns); },
            prune: (o: string, ns: string[]) => rotation.prune(o, ns),
            flush: () => rotation.flush(),
          },
          maxNamespacesPerRun: opts.maxNamespacesPerRun ?? 0,
        },
      }),
      orbit: {
        kind: 'workloads', investigationKinds: KINDS,
        runInvestigation: async (_kind, ctx) => {
          await ctx.verdictClient.chat({ messages: [] });
          return null;
        },
      },
      ...opts.over,
    };
    return { config, entries, deliveries, marked, rotation };
  }

  const verdictEntries = (entries: AuditEntry[]) => entries.filter((e) => e.tool === 'verdict.append');
  const ticksOf = (entries: AuditEntry[]): TickSummary[] =>
    entries.map((e) => parseTickSummaryFromEntry(e)).filter((t): t is TickSummary => !!t);

  test('a halt in the middle of a namespace appends nothing, delivers nothing and stamps the namespace visited', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: nsNames(5), callUsd: 0.15 });
    const result = await triggerRun(h.config);
    // ns-01 kind-a (0.00) + kind-b (0.15); ns-02 kind-a (0.30); ns-02 kind-b sees 0.45 >= cap and halts.
    expect(verdictEntries(h.entries)).toEqual([]);
    expect(h.deliveries).toEqual([]);
    expect(result.inconclusive).toEqual([]);
    expect(result.delivered).toEqual([]);
    expect(result.runFailures).toEqual([]);
    expect(result.scope).toEqual({ visited: ['ns-01', 'ns-02'], billed: ['ns-01', 'ns-02'], deferred: ['ns-03', 'ns-04', 'ns-05'] });
    expect(h.marked).toEqual(['ns-01', 'ns-02']);
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('run budget reached'))).toEqual([
      '[orchestrator] workloads run budget reached; deferred 3 namespace(s) and 1 kind(s) to the next tick',
    ]);
  });

  test('the tick records the deferral as counts: not a failure, skipped kinds are not attempted, budgetHalted is set', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: nsNames(5), callUsd: 0.15 });
    await triggerRun(h.config);
    const [tick] = ticksOf(h.entries);
    expect(tick!.scope).toEqual({ mode: 'all', total: 5, visited: 2, billed: 2, deferred: 3, budgetHalted: true });
    // 2 namespaces x 2 kinds entered, one kind never started: 3 attempted, 3 completed, 0 failed.
    expect(tick).toMatchObject({ kinds: 3, attempted: 3, completed: 3, failed: [], failedCount: 0 });
  });

  test('a halt at the start of a namespace (previous namespace finished over the cap) is the same deferral', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: nsNames(3), callUsd: 0.2 });
    const result = await triggerRun(h.config);
    // ns-01 kind-a (0.0), kind-b (0.2 < cap), then 0.4 >= cap before ns-02.
    expect(result.scope).toEqual({ visited: ['ns-01'], billed: ['ns-01'], deferred: ['ns-02', 'ns-03'] });
    expect(verdictEntries(h.entries)).toEqual([]);
    expect(h.deliveries).toEqual([]);
    expect(ticksOf(h.entries)[0]!.scope).toMatchObject({ budgetHalted: true, deferred: 2 });
    expect(log.mock.calls.map((c) => String(c[0]))).toContain(
      '[orchestrator] workloads run budget reached; deferred 2 namespace(s) and 0 kind(s) to the next tick',
    );
  });

  test('no budget halt: no log line and no budgetHalted key', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: nsNames(3), callUsd: 0.01 });
    await triggerRun(h.config);
    expect(ticksOf(h.entries)[0]!.scope).toEqual({ mode: 'all', total: 3, visited: 3, billed: 3, deferred: 0 });
    expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('run budget reached'))).toBe(false);
  });

  test('the log line carries no namespace name or cluster text', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: ['canary-prod', 'canary-two', 'canary-three'], callUsd: 0.5 });
    await triggerRun(h.config);
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('run budget reached'))!;
    expect(line).not.toContain('canary');
    expect(line).toMatch(/^\[orchestrator\] workloads run budget reached; deferred \d+ namespace\(s\) and \d+ kind\(s\) to the next tick$/);
  });

  test('legacy single-namespace mode defers too: no Inconclusive verdict, no delivery, tick still lists the kind as failed budget', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: [], callUsd: 0.5, maxUsdPerRun: 0.3, multi: false });
    const result = await triggerRun(h.config);
    expect(result.inconclusive).toEqual([]);
    expect(result.delivered).toEqual([]);
    expect(verdictEntries(h.entries)).toEqual([]);
    expect(h.deliveries).toEqual([]);
    const [tick] = ticksOf(h.entries);
    expect(tick!.scope).toBeUndefined();
    expect(tick!.failed).toEqual([{ kind: 'kind-b', reason: 'budget', cause: null }]);
    expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('run budget reached'))).toEqual([
      '[orchestrator] workloads run budget reached; deferred 0 namespace(s) and 1 kind(s) to the next tick',
    ]);
  });

  test('a kind deferred by budget is visited first on the next run, then the usual order', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const budgetDeferrals = new Map<string, string[]>();
    const visits: string[] = [];
    const orbit = (): RunConfig['orbit'] => ({
      kind: 'workloads', investigationKinds: KINDS,
      runInvestigation: async (kind, ctx) => { visits.push(kind); await ctx.verdictClient.chat({ messages: [] }); return null; },
    });
    const first = harness({ namespaces: [], callUsd: 0.5, maxUsdPerRun: 0.3, multi: false, over: { budgetDeferrals, orbit: orbit() } });
    await triggerRun(first.config);
    expect(visits).toEqual(['kind-a']); // kind-b starved
    visits.length = 0;
    const second = harness({ namespaces: [], callUsd: 0.5, maxUsdPerRun: 0.3, multi: false, over: { budgetDeferrals, orbit: orbit() } });
    await triggerRun(second.config);
    expect(visits).toEqual(['kind-b']); // visited first; now kind-a is the one deferred
    visits.length = 0;
    const third = harness({ namespaces: [], callUsd: 0.5, maxUsdPerRun: 0.3, multi: false, over: { budgetDeferrals, orbit: orbit() } });
    await triggerRun(third.config);
    expect(visits).toEqual(['kind-a']);
  });

  test('a run that defers nothing clears the memory, restoring the declared order', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const budgetDeferrals = new Map<string, string[]>();
    const visits: string[] = [];
    const orbit: RunConfig['orbit'] = {
      kind: 'workloads', investigationKinds: KINDS,
      runInvestigation: async (kind) => { visits.push(kind); return null; },
    };
    budgetDeferrals.set('local|workloads|legacy-ns', ['kind-b']);
    const h = harness({ namespaces: [], callUsd: 0.01, multi: false, over: { budgetDeferrals, orbit } });
    await triggerRun(h.config);
    expect(visits).toEqual(['kind-b', 'kind-a']);
    expect([...budgetDeferrals.values()].flat()).toEqual([]);
    visits.length = 0;
    await triggerRun(harness({ namespaces: [], callUsd: 0.01, multi: false, over: { budgetDeferrals, orbit } }).config);
    expect(visits).toEqual(['kind-a', 'kind-b']);
  });

  test('the DAILY cap still announces once with an Inconclusive record in multi mode', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dailyBudget = new DailyBudget({ maxUsd: 1 });
    dailyBudget.record(5);
    const h = harness({ namespaces: nsNames(3), callUsd: 0.01, over: { dailyBudget } });
    const result = await triggerRun(h.config);
    expect(result.inconclusive).toHaveLength(1);
    expect(verdictEntries(h.entries)).toHaveLength(1);
    expect(ticksOf(h.entries)[0]!.scope).not.toHaveProperty('budgetHalted');
  });

  test('genuine investigation failures in multi mode still produce Inconclusive records', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = harness({ namespaces: ['team-a'], callUsd: 0.01 });
    h.config.orbit = { ...h.config.orbit!, runInvestigation: async () => { throw new Error('boom'); } };
    const result = await triggerRun(h.config);
    expect(result.inconclusive.map((i) => i.reason)).toEqual(['error', 'error']);
    expect(verdictEntries(h.entries)).toHaveLength(2);
    expect(h.deliveries).toHaveLength(2);
  });

  test('the single appendVerdict() call site is unchanged', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./run.ts', import.meta.url), 'utf8');
    expect(src.match(/await appendVerdictUnlessRepeat\(/g)).toHaveLength(1);
    expect(src.match(/await appendVerdict\(/g)).toBeNull();
    expect(typeof appendVerdict).toBe('function');
  });

  // N=20 namespaces, K=10, cap = $0.3125, input always changed (worst case), one orbit, real RotationStore.
  describe('simulation: every namespace is billed within a bounded number of ticks', () => {
    const N = 20;
    const K = 10;
    interface Row { callUsd: number; ticksToFull: number; billedFirstTick: number; appended: number; deliveries: number }

    async function simulate(callUsd: number, maxTicks = 3 * N): Promise<Row & { perTickBilled: number[] }> {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      let clock = 0;
      const rotation = new RotationStore({ now: () => ++clock });
      const names = nsNames(N);
      const everBilled = new Set<string>();
      const perTickBilled: number[] = [];
      let appended = 0;
      let deliveries = 0;
      let ticksToFull = -1;
      for (let tick = 1; tick <= maxTicks && ticksToFull < 0; tick++) {
        const h = harness({ namespaces: names, callUsd, maxNamespacesPerRun: K, rotation });
        const r = await triggerRun(h.config);
        appended += verdictEntries(h.entries).length;
        deliveries += h.deliveries.length;
        perTickBilled.push(r.scope!.billed.length);
        for (const ns of r.scope!.billed) everBilled.add(ns);
        if (everBilled.size === N) ticksToFull = tick;
      }
      return { callUsd, ticksToFull, billedFirstTick: perTickBilled[0]!, appended, deliveries, perTickBilled };
    }

    test.each([0.01, 0.04, 0.08, 0.15, 0.3, 1.0])('cost per call $%s: no starvation, nothing appended, nothing delivered', async (callUsd) => {
      const row = await simulate(callUsd);
      // The first kind of the first namespace always runs, so every tick bills at least one namespace.
      expect(Math.min(...row.perTickBilled)).toBeGreaterThanOrEqual(1);
      expect(row.ticksToFull).toBeGreaterThan(0);
      expect(row.ticksToFull).toBeLessThanOrEqual(N); // worst case one namespace per tick
      expect(row.appended).toBe(0);
      expect(row.deliveries).toBe(0);
      if (process.env.ORBITAL_SIM_TABLE) {
        process.stdout.write(`SIM cost=${callUsd} billed/tick1=${row.billedFirstTick} appended=${row.appended} deliveries=${row.deliveries} ticksToFull=${row.ticksToFull}\n`);
      }
    });
  });
});
