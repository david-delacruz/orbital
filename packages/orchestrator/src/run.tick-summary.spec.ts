import { describe, test, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DailyBudget, FAILURE_CAUSE, JsonlAuditStore, ToolRegistry, kubeDeniedCause, parseTickSummaryFromEntry,
  type AuditEntry, type TickSummary,
} from '@orbital/core';
import { triggerRun, type RunConfig } from './run.js';
import { fakeLLMClient } from './test-helpers.js';

const FAKE_CLIENT = fakeLLMClient();

describe('triggerRun tick summary', () => {
  const files: string[] = [];
  afterEach(() => {
    for (const f of files) {
      fs.rmSync(f, { force: true });
      fs.rmSync(`${f}.lock`, { force: true });
    }
    files.length = 0;
    vi.restoreAllMocks();
  });

  function makeStore() {
    const filePath = path.join(os.tmpdir(), `orch-tick-${Date.now()}-${Math.random()}.jsonl`);
    files.push(filePath);
    return new JsonlAuditStore(filePath);
  }

  async function entriesOf(store: JsonlAuditStore): Promise<AuditEntry[]> {
    const out: AuditEntry[] = [];
    for await (const e of store.read()) out.push(e);
    return out;
  }

  const registry = new ToolRegistry([
    { name: 'list_pods', description: 'x', execute: async () => '{"pods":[{},{},{}]}' },
    { name: 'list_services', description: 'x', execute: async () => '{"services":[{}]}' },
  ]);

  function config(store: JsonlAuditStore, over: Partial<RunConfig> = {}): RunConfig {
    return {
      namespace: 'firstrun-apps', store, registry,
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
      recordTickSummary: true,
      orbit: {
        kind: 'workloads',
        investigationKinds: ['kind-ok', 'kind-denied', 'kind-slow'],
        runInvestigation: async (kind, ctx) => {
          await ctx.registry.dispatch('list_pods', {});
          await ctx.registry.dispatch('list_services', {});
          if (kind === 'kind-denied') throw new Error('list_pods failed: HTTP-Code: 403\nMessage: Forbidden');
          if (kind === 'kind-slow') return new Promise(() => undefined);
          return null;
        },
      },
      investigationTimeoutMs: 50,
      ...over,
    };
  }

  test('(a) appends exactly one orbital.tick entry, last, after every Inconclusive append', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();
    await triggerRun(config(store));
    const entries = await entriesOf(store);
    const ticks = entries.filter((e) => e.tool === 'orbital.tick');
    expect(ticks).toHaveLength(1);
    expect(entries[entries.length - 1]).toBe(ticks[0]);
    const tick = parseTickSummaryFromEntry(ticks[0]!) as TickSummary;
    expect(tick).toMatchObject({
      orbit: 'workloads', namespace: 'firstrun-apps', kinds: 3, attempted: 3, completed: 1, findings: 0,
      kubeApi: 'unknown', dailyCapReached: false,
      resourcesRead: { pods: 3, services: 1 },
    });
    expect(tick.failed).toEqual([
      { kind: 'kind-denied', reason: 'error', cause: kubeDeniedCause('list_pods') },
      { kind: 'kind-slow', reason: 'timeout', cause: null },
    ]);
  });

  test('(b) without recordTickSummary no tick entry is written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();
    await triggerRun(config(store, { recordTickSummary: undefined }));
    expect((await entriesOf(store)).filter((e) => e.tool === 'orbital.tick')).toHaveLength(0);
  });

  test('(c) an unreachable Kubernetes API fast-fails every kind without running an investigation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();
    const runInvestigation = vi.fn(async () => null);
    const started = Date.now();
    const result = await triggerRun(config(store, {
      kubeProbe: async () => 'unreachable',
      orbit: { kind: 'workloads', investigationKinds: ['kind-ok', 'kind-denied', 'kind-slow'], runInvestigation },
      investigationTimeoutMs: 120_000,
    }));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(runInvestigation).not.toHaveBeenCalled();
    expect(result.inconclusive).toHaveLength(3);
    const entries = await entriesOf(store);
    const verdictTexts = entries.filter((e) => e.tool === 'verdict.append').map((e) => JSON.stringify(e.args));
    expect(verdictTexts).toHaveLength(3);
    for (const t of verdictTexts) expect(t).toContain(FAILURE_CAUSE.kubeUnreachable);
    const tick = parseTickSummaryFromEntry(entries.find((e) => e.tool === 'orbital.tick')!) as TickSummary;
    expect(tick.kubeApi).toBe('unreachable');
    expect(tick).toMatchObject({ attempted: 3, completed: 0 });
    expect(tick.failed.map((f) => f.cause)).toEqual([FAILURE_CAUSE.kubeUnreachable, FAILURE_CAUSE.kubeUnreachable, FAILURE_CAUSE.kubeUnreachable]);
  });

  test('(c2) an unauthorized probe discards the input gate entry and records the token cause', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();
    const inputGate = { unchanged: vi.fn(() => false), commit: vi.fn(), discard: vi.fn() };
    await triggerRun(config(store, { kubeProbe: async () => 'unauthorized', inputGate }));
    expect(inputGate.discard).toHaveBeenCalledTimes(3);
    expect(inputGate.commit).not.toHaveBeenCalled();
    const entries = await entriesOf(store);
    const tick = parseTickSummaryFromEntry(entries.find((e) => e.tool === 'orbital.tick')!) as TickSummary;
    expect(tick.kubeApi).toBe('unauthorized');
    expect(tick.failed[0]!.cause).toBe(FAILURE_CAUSE.kubeUnauthorized);
  });

  test('(d) once the daily cap is reached the tick is flagged, attempts nothing and counts no failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const store = makeStore();
    const dailyBudget = new DailyBudget({ maxUsd: 1 });
    dailyBudget.record(5);
    const runInvestigation = vi.fn(async () => null);
    const cfg = config(store, { dailyBudget, orbit: { kind: 'workloads', investigationKinds: ['a', 'b', 'c'], runInvestigation } });
    await triggerRun(cfg); // announces the pause
    await triggerRun(cfg); // silent
    expect(runInvestigation).not.toHaveBeenCalled();
    const ticks = (await entriesOf(store)).filter((e) => e.tool === 'orbital.tick').map((e) => parseTickSummaryFromEntry(e) as TickSummary);
    expect(ticks).toHaveLength(2);
    for (const t of ticks) expect(t).toMatchObject({ dailyCapReached: true, attempted: 0, completed: 0, failed: [] });
  });

  test('(e) a failed tick append never throws out of triggerRun and is recorded in runFailures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();
    const realAppend = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementation(async (input) => {
      if (input.tool === 'orbital.tick') throw new Error('disk full');
      return realAppend(input);
    });
    const result = await triggerRun(config(store));
    expect(result.runFailures).toContainEqual({ investigationKind: 'tick-summary', reason: 'tick summary append failed' });
  });
});
