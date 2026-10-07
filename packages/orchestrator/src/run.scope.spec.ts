import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BudgetGate, DailyBudget, InputGate, JsonlAuditStore, ToolRegistry, createRunObserver, effectiveMaxUsdPerRun,
  parseTickSummaryFromEntry, FAILURE_CAUSE, kubeDeniedCause,
  type AuditEntry, type RunObserver, type TickSummary, type Verdict,
} from '@orbital/core';
import { triggerRun, type RunConfig } from './run.js';
import { fakeLLMClient } from './test-helpers.js';

const KINDS = ['kind-a', 'kind-b'] as const;
const MODEL = 'stub-model';

/** Input tokens that make exactly one chat() cost `usd` under the gate's own price lookup. */
function usageCosting(usd: number) {
  const g = new BudgetGate({ model: MODEL });
  g.recordUsage({ inputTokens: 1_000_000, outputTokens: 0 });
  return { inputTokens: Math.round((usd / g.estimatedUsd()) * 1_000_000), outputTokens: 0 };
}

function verdictFor(id: string, ns: string): Verdict {
  return {
    id, severity: 'LOW', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: id, whatHappened: '', timeline: [], evidence: [],
    checked: [], recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: { namespace: ns, pod: id }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

describe('triggerRun with a multi-namespace scope (ADR 0011)', () => {
  const files: string[] = [];
  let observer: RunObserver;
  beforeAll(() => {
    observer = createRunObserver({ port: 0 });
  });
  afterEach(() => {
    for (const f of files) {
      fs.rmSync(f, { force: true });
      fs.rmSync(`${f}.lock`, { force: true });
    }
    files.length = 0;
    vi.restoreAllMocks();
  });

  function makeStore() {
    const filePath = path.join(os.tmpdir(), `orch-scope-${Date.now()}-${Math.random()}.jsonl`);
    files.push(filePath);
    return new JsonlAuditStore(filePath);
  }

  async function entriesOf(store: JsonlAuditStore): Promise<AuditEntry[]> {
    const out: AuditEntry[] = [];
    for await (const e of store.read()) out.push(e);
    return out;
  }

  const nsNames = (n: number) => Array.from({ length: n }, (_, i) => `ns-${String(i + 1).padStart(2, '0')}`);

  /** Harness: a spy registry (PP9), a rotation fake and an orbit whose investigations read the
   *  namespace, honour the input gate like the real ones, and make one model call when input changed. */
  function harness(opts: {
    namespaces: string[] | (() => Promise<string[]>);
    maxNamespacesPerRun?: number;
    callUsd?: number;
    appendFindings?: boolean;
    maxUsdPerRun?: number;
    inputGate?: InputGate;
    over?: Partial<RunConfig>;
    store?: JsonlAuditStore;
  }) {
    const store = opts.store ?? makeStore();
    const dispatched: Array<{ name: string; namespace: unknown }> = [];
    const registry = new ToolRegistry([{
      name: 'list_pods', description: 'x',
      execute: async (input) => {
        dispatched.push({ name: 'list_pods', namespace: (input as { namespace?: unknown }).namespace });
        return '{"pods":[{}]}';
      },
    }]);
    const visitedOrder: string[] = [];
    const marked: string[] = [];
    const calls: string[] = [];
    const rotation = {
      order: vi.fn((_orbit: string, ns: string[]) => { calls.push('order'); return [...ns]; }),
      markVisited: vi.fn((_orbit: string, ns: string) => { calls.push('mark'); marked.push(ns); }),
      prune: vi.fn(() => { calls.push('prune'); }),
      flush: vi.fn(() => { calls.push('flush'); }),
    };
    const client = fakeLLMClient(usageCosting(opts.callUsd ?? 0.01), MODEL);
    const resolve = typeof opts.namespaces === 'function' ? opts.namespaces : async () => opts.namespaces as string[];
    const config: RunConfig = {
      namespace: 'unused-in-multi', store, registry, runObserver: observer,
      triageClient: client, verdictClient: client, inputGate: opts.inputGate,
      maxUsdPerRun: opts.maxUsdPerRun,
      scope: { mode: 'all', resolve, rotation, maxNamespacesPerRun: opts.maxNamespacesPerRun ?? 0 },
      orbit: {
        kind: 'workloads',
        investigationKinds: KINDS,
        runInvestigation: async (kind, ctx) => {
          await ctx.registry.dispatch('list_pods', { namespace: ctx.namespace });
          visitedOrder.push(`${ctx.namespace}/${kind}`);
          if (ctx.inputGate?.unchanged(kind, { ns: ctx.namespace })) return null;
          await ctx.verdictClient.chat({ messages: [] });
          if (!opts.appendFindings) return null;
          const v = verdictFor(`VRD-${kind}-${ctx.namespace}`, ctx.namespace);
          await store.append({ timestamp: v.issuedAt, actor: 'orbital-orchestrator', tool: 'verdict.append', args: { verdict: v }, decision: 'log' });
          return v;
        },
      },
      ...opts.over,
    };
    return { config, store, dispatched, visitedOrder, marked, rotation, calls };
  }

  test('(a) every kind runs once per namespace and every dispatched tool input stays in scope (PP9)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const scope = ['team-a', 'team-b', 'team-c'];
    const h = harness({ namespaces: scope });
    const result = await triggerRun(h.config);
    expect(h.visitedOrder).toEqual(scope.flatMap((ns) => KINDS.map((k) => `${ns}/${k}`)));
    expect(h.dispatched).toHaveLength(6);
    for (const d of h.dispatched) expect(scope).toContain(d.namespace);
    expect(result.scope).toEqual({ visited: scope, billed: scope, deferred: [] });
    expect(h.rotation.order).toHaveBeenCalledWith('workloads', scope);
  });

  test('(b) 50 namespaces, K=10, every input changed: 10 billed, 10 visited, 40 deferred', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const names = nsNames(50);
    const h = harness({ namespaces: names, maxNamespacesPerRun: 10 });
    const result = await triggerRun(h.config);
    expect(result.scope!.billed).toEqual(names.slice(0, 10));
    expect(result.scope!.visited).toEqual(names.slice(0, 10));
    expect(result.scope!.deferred).toEqual(names.slice(10));
    expect(result.scope!.visited.length + result.scope!.deferred.length).toBe(50);
    expect(log.mock.calls.map((c) => String(c[0]))).toContain(
      '[orchestrator] workloads scope: visited=10/50 billed=10 deferred=40 cap=none',
    );
  });

  test('(c) unchanged namespaces cost nothing and do not use up the K budget', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const names = nsNames(50);
    const inputGate = new InputGate({ maxAgeMs: 3_600_000 });
    for (const ns of names.slice(0, 30)) {
      for (const k of KINDS) {
        inputGate.unchanged(`${ns}/${k}`, { ns });
        inputGate.commit(`${ns}/${k}`);
      }
    }
    const h = harness({ namespaces: names, maxNamespacesPerRun: 10, inputGate });
    const result = await triggerRun(h.config);
    expect(result.scope!.visited).toEqual(names.slice(0, 40));
    expect(result.scope!.billed).toEqual(names.slice(30, 40));
    expect(result.scope!.deferred).toEqual(names.slice(40));
  });

  // Stale requirement replaced (ADR 0011 D-budget-deferral): this used to expect an Inconclusive 'budget' verdict
  // for the kind the cap cut off. In multi-namespace mode a per-run budget halt is now a silent deferral.
  test('(d) a budget halt in the middle of namespace 2 defers its remaining kinds and the rest without any record', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const names = nsNames(5);
    const store = makeStore();
    // Each call costs 0.1 and the cap is 0.25. The gate is checked before every kind, seeing the spend so far:
    // ns-01 kind-a (0.0), kind-b (0.1), ns-02 kind-a (0.2), then ns-02 kind-b sees 0.3 >= 0.25 and halts.
    const h = harness({ namespaces: names, callUsd: 0.1, maxUsdPerRun: 0.25, appendFindings: true, store });
    const result = await triggerRun(h.config);
    expect(result.scope!.visited).toEqual(['ns-01', 'ns-02']);
    expect(result.scope!.deferred).toEqual(['ns-03', 'ns-04', 'ns-05']);
    expect(result.inconclusive).toEqual([]);
    const verdicts = (await entriesOf(store)).filter((e) => e.tool === 'verdict.append');
    // ns-01: 2 findings; ns-02: 1 finding. No Inconclusive record for the deferred kind.
    expect(verdicts).toHaveLength(3);
    for (const v of verdicts) expect((v.args as { verdict: Verdict }).verdict.status).toBe('Open');
  });

  test('(e) daily cap exhausted before the run: one announcement, no namespace visited', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dailyBudget = new DailyBudget({ maxUsd: 1 });
    dailyBudget.record(5);
    const h = harness({ namespaces: nsNames(3), over: { dailyBudget } });
    const result = await triggerRun(h.config);
    expect(h.visitedOrder).toEqual([]);
    expect(result.inconclusive).toHaveLength(1);
    expect(result.scope).toEqual({ visited: [], billed: [], deferred: nsNames(3) });
    expect(h.marked).toEqual([]);
  });

  test('(f) zero namespaces: nothing appended and the log says so', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const store = makeStore();
    const h = harness({ namespaces: [], store });
    const result = await triggerRun(h.config);
    expect(result.scope).toEqual({ visited: [], billed: [], deferred: [] });
    expect(await entriesOf(store)).toHaveLength(0);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain('scope: no namespaces in scope');
  });

  test('(g) a failing namespace discovery returns a run failure, appends nothing and logs a fixed cause', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();
    const h = harness({
      namespaces: async () => { throw Object.assign(new Error('namespaces is forbidden: User "system:serviceaccount:x:y"'), { code: 403 }); },
      store,
    });
    const result = await triggerRun(h.config);
    expect(result.runFailures).toEqual([{ investigationKind: '*', reason: 'namespace discovery failed' }]);
    expect(await entriesOf(store)).toHaveLength(0);
    const logged = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('namespace discovery failed');
    expect(logged).toContain(kubeDeniedCause(''));
    expect(logged).not.toContain('system:serviceaccount');
  });

  test('(h) Inconclusive ids carry the namespace in multi mode', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = harness({ namespaces: ['team-a'] });
    h.config.orbit = { ...h.config.orbit!, runInvestigation: async () => { throw new Error('boom'); } };
    const store = h.store;
    await triggerRun(h.config);
    const ids = (await entriesOf(store)).map((e) => (e.args as { verdict: Verdict }).verdict.id);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(/^VRD-inconclusive-[a-z-]+-team-a-/);
  });

  test('(i) the rotation is told about visited namespaces only', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: nsNames(6), maxNamespacesPerRun: 2 });
    await triggerRun(h.config);
    expect(h.marked).toEqual(['ns-01', 'ns-02']);
    expect(h.rotation.markVisited).toHaveBeenCalledWith('workloads', 'ns-01');
  });

  test('rotation: prunes with the resolved scope before ordering and flushes exactly once after the namespaces', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: nsNames(5) });
    await triggerRun(h.config);
    expect(h.rotation.prune).toHaveBeenCalledTimes(1);
    expect(h.rotation.prune).toHaveBeenCalledWith('workloads', nsNames(5));
    expect(h.rotation.flush).toHaveBeenCalledTimes(1);
    expect(h.calls.indexOf('prune')).toBeLessThan(h.calls.indexOf('order'));
    expect(h.calls.at(-1)).toBe('flush');
    expect(h.calls.filter((c) => c === 'mark')).toHaveLength(5);
  });

  test('rotation: a failed namespace discovery prunes nothing because the scope is unknown', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = harness({ namespaces: async () => { throw new Error('x'); } });
    await triggerRun(h.config);
    expect(h.rotation.prune).not.toHaveBeenCalled();
  });

  test('wall clock: once maxRunMs has elapsed the remaining namespaces are deferred in rotation order, and the first namespace always runs', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let t = 0;
    const h = harness({ namespaces: nsNames(10), over: { nowMs: () => t } });
    h.config.scope = { ...h.config.scope!, maxRunMs: 1000 };
    const inner = h.config.orbit!.runInvestigation;
    h.config.orbit = { ...h.config.orbit!, runInvestigation: async (kind, ctx) => { t += 200; return inner(kind, ctx); } };
    const result = await triggerRun(h.config);
    // 2 kinds x 200 ms = 400 ms per namespace: ns-01 (0), ns-02 (400), ns-03 (800), then 1200 >= 1000
    expect(result.scope!.visited).toEqual(['ns-01', 'ns-02', 'ns-03']);
    expect(result.scope!.deferred).toEqual(nsNames(10).slice(3));
    expect(h.marked).toEqual(['ns-01', 'ns-02', 'ns-03']);
  });

  test('wall clock: a budget already spent before the first namespace still lets the first namespace run', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let t = 0;
    const h = harness({ namespaces: nsNames(3), over: { nowMs: () => (t += 5000) } });
    h.config.scope = { ...h.config.scope!, maxRunMs: 1 };
    const result = await triggerRun(h.config);
    expect(result.scope!.visited).toEqual(['ns-01']);
    expect(result.scope!.deferred).toEqual(['ns-02', 'ns-03']);
  });

  test('wall clock: failing namespaces count too (the cap is on time, not on billed namespaces)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let t = 0;
    const h = harness({ namespaces: nsNames(20), over: { nowMs: () => t } });
    h.config.scope = { ...h.config.scope!, maxRunMs: 1000, maxNamespacesPerRun: 10 };
    h.config.orbit = { ...h.config.orbit!, runInvestigation: async () => { t += 300; throw new Error('boom'); } };
    const result = await triggerRun(h.config);
    expect(result.scope!.billed).toEqual([]);
    expect(result.scope!.visited.length).toBeLessThan(20);
    expect(result.scope!.visited.length + result.scope!.deferred.length).toBe(20);
  });

  test('wall clock: 0 or unset means unlimited', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let t = 0;
    const h = harness({ namespaces: nsNames(5), over: { nowMs: () => (t += 10_000_000) } });
    h.config.scope = { ...h.config.scope!, maxRunMs: 0 };
    expect((await triggerRun(h.config)).scope!.visited).toHaveLength(5);
  });

  test('heartbeat: touched once before each namespace entered, so a long run keeps the liveness probe fresh', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const heartbeat = vi.fn();
    const h = harness({ namespaces: nsNames(4), maxNamespacesPerRun: 2, over: { heartbeat } });
    await triggerRun(h.config);
    // K=2 billed namespaces are entered; the deferred ones are not worked on
    expect(heartbeat).toHaveBeenCalledTimes(2);
  });

  test('heartbeat: a throwing callback never aborts the run', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: nsNames(2), over: { heartbeat: () => { throw new Error('disk'); } } });
    expect((await triggerRun(h.config)).scope!.visited).toEqual(['ns-01', 'ns-02']);
  });

  test('legacy configs (no scope) keep bare gate keys, one namespace and no scope result', async () => {
    const seen: unknown[] = [];
    const gate = { unchanged: vi.fn(() => false), commit: vi.fn(), discard: vi.fn() };
    const result = await triggerRun({
      namespace: 'ns', store: makeStore(), registry: new ToolRegistry(), runObserver: observer,
      triageClient: fakeLLMClient(), verdictClient: fakeLLMClient(), inputGate: gate,
      orbit: { kind: 'fake', investigationKinds: ['k'], runInvestigation: async (_k, ctx) => (seen.push(ctx.namespace), ctx.inputGate?.unchanged('k', {}), null) },
    });
    expect(seen).toEqual(['ns']);
    expect(gate.unchanged).toHaveBeenCalledWith('k', {});
    expect(gate.commit).toHaveBeenCalledWith('k');
    expect(result.scope).toBeUndefined();
  });

  test('the cost log line prints the cap in multi mode', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ namespaces: ['team-a'], maxUsdPerRun: 0.3125 });
    await triggerRun(h.config);
    expect(log.mock.calls.map((c) => String(c[0]))).toContain(
      '[orchestrator] workloads scope: visited=1/1 billed=1 deferred=0 cap=$0.3125',
    );
  });

  // PP4: bounded spend and bounded billed namespaces over a grid of N, K, per-call cost and cap.
  test('PP4: spend never exceeds the cap plus one call and billed namespaces never exceed K', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let runs = 0;
    for (const n of [1, 5, 20, 60]) {
      for (const k of [0, 1, 10]) {
        for (const perCall of [0.01, 0.05, 0.2]) {
          for (const cap of [0.05, 0.3125, 1]) {
            const h = harness({ namespaces: nsNames(n), maxNamespacesPerRun: k, callUsd: perCall, maxUsdPerRun: cap });
            const r = await triggerRun(h.config);
            expect(r.totalCostUsd, `N=${n} K=${k} call=${perCall} cap=${cap}`).toBeLessThanOrEqual(cap + perCall + 1e-9);
            if (k > 0) expect(r.scope!.billed.length).toBeLessThanOrEqual(k);
            expect(r.scope!.visited.length + r.scope!.deferred.length).toBe(n);
            runs++;
          }
        }
      }
    }
    expect(runs).toBe(108);
  });

  test('PP4: with the daily-share cap, one tick across 4 orbits stays within maxUsdPerDay / dailyCapMinTicks', () => {
    for (const day of [1, 5, 20]) {
      const cap = effectiveMaxUsdPerRun({ maxUsdPerRun: 5, maxUsdPerDay: day, dailyCapMinTicks: 4, orbitCount: 4, multi: true })!;
      expect(4 * cap).toBeLessThanOrEqual(day / 4 + 1e-9);
    }
  });

  describe('tick summary (ADR 0011 D9)', () => {
    async function ticksOf(store: JsonlAuditStore): Promise<TickSummary[]> {
      return (await entriesOf(store)).map((e) => parseTickSummaryFromEntry(e)).filter((t): t is TickSummary => !!t);
    }

    test('one aggregated tick per orbit run: no namespace, scope counts, kinds scaled by visited namespaces', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const store = makeStore();
      const h = harness({ namespaces: nsNames(5), maxNamespacesPerRun: 2, store, over: { recordTickSummary: true } });
      h.config.orbit = {
        ...h.config.orbit!,
        runInvestigation: async (kind, ctx) => {
          await ctx.registry.dispatch('list_pods', { namespace: ctx.namespace });
          await ctx.verdictClient.chat({ messages: [] });
          if (kind === 'kind-b') throw new Error('list_pods failed: HTTP-Code: 403\nMessage: Forbidden');
          return null;
        },
      };
      await triggerRun(h.config);
      const ticks = await ticksOf(store);
      expect(ticks).toHaveLength(1);
      const t = ticks[0]!;
      expect(t.namespace).toBeUndefined();
      expect(t.scope).toEqual({ mode: 'all', total: 5, visited: 2, billed: 2, deferred: 3 });
      expect(t).toMatchObject({ orbit: 'workloads', kinds: 4, attempted: 4, completed: 2, failedCount: 2 });
      // The same failure in two namespaces is one distinct triple, but both failures are counted.
      expect(t.failed).toEqual([{ kind: 'kind-b', reason: 'error', cause: kubeDeniedCause('list_pods') }]);
      // Stale requirement replaced (ADR 0011 D9, review): resourcesRead is the SUM over visited namespaces (max
      // within one namespace), so "read N pods" in the status text is honest. The old assertion codified the max.
      expect(t.resourcesRead).toEqual({ pods: 2 });
    });

    test('resourcesRead sums the namespaces and keeps the largest list within one namespace', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const store = makeStore();
      const sizes: Record<string, number[]> = { 'ns-01': [3, 1], 'ns-02': [5] };
      const h = harness({ namespaces: ['ns-01', 'ns-02'], store, over: { recordTickSummary: true } });
      let call = 0;
      h.config.registry = new ToolRegistry([{
        name: 'list_pods', description: 'x',
        execute: async (input) => {
          const ns = (input as { namespace: string }).namespace;
          const n = (sizes[ns] ?? [0])[call++ % (sizes[ns]?.length ?? 1)] ?? 0;
          return JSON.stringify({ pods: Array.from({ length: n }, () => ({})) });
        },
      }]);
      await triggerRun(h.config);
      const t = (await ticksOf(store))[0]!;
      // ns-01 lists 3 then 1 pods (max 3), ns-02 lists 5: 3 + 5
      expect(t.resourcesRead.pods).toBe(8);
    });

    test('a failed namespace discovery is recorded as one failed attempt with a fixed cause', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const store = makeStore();
      const h = harness({
        namespaces: async () => { throw Object.assign(new Error('nope'), { code: 403 }); },
        store, over: { recordTickSummary: true },
      });
      await triggerRun(h.config);
      const [t] = await ticksOf(store);
      expect(t).toMatchObject({
        kinds: 1, attempted: 1, completed: 0, failedCount: 1,
        failed: [{ kind: 'namespace-discovery', reason: 'error', cause: kubeDeniedCause('') }],
        scope: { mode: 'all', total: 0, visited: 0, billed: 0, deferred: 0 },
      });
    });

    test('a daily-cap-skipped run reports dailyCapReached and no attempts', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const dailyBudget = new DailyBudget({ maxUsd: 1 });
      dailyBudget.record(5);
      const store = makeStore();
      const h = harness({ namespaces: nsNames(3), store, over: { dailyBudget, recordTickSummary: true } });
      await triggerRun(h.config);
      const ticks = (await ticksOf(store));
      expect(ticks[0]).toMatchObject({ dailyCapReached: true, attempted: 0, completed: 0, scope: { visited: 0, deferred: 3 } });
      expect(FAILURE_CAUSE.dailyCap).toBeTruthy();
    });
  });
});
