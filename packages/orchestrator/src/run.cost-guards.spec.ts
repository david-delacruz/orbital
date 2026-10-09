import { describe, test, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DailyBudget, InputGate, JsonlAuditStore, ToolRegistry, type Verdict } from '@orbital/core';
import { triggerRun } from './run.js';
import { fakeLLMClient } from './test-helpers.js';

const EMPTY_REGISTRY = new ToolRegistry();
const FAKE_CLIENT = fakeLLMClient();

describe('triggerRun cost guards', () => {
  const files: string[] = [];
  afterEach(() => {
    for (const f of files) {
      fs.rmSync(f, { force: true });
      fs.rmSync(`${f}.lock`, { force: true });
    }
    files.length = 0;
    vi.restoreAllMocks();
  });

  function store() {
    const filePath = path.join(os.tmpdir(), `orch-cost-${Date.now()}-${Math.random()}.jsonl`);
    files.push(filePath);
    return new JsonlAuditStore(filePath);
  }

  const gate = () => ({ unchanged: vi.fn(() => false), commit: vi.fn(), discard: vi.fn() });

  test('a finished investigation commits its input to the gate, and a failed one discards it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const inputGate = gate();
    const runInvestigation = vi.fn(async (kind: string) => {
      if (kind === 'bad') throw new Error('model down');
      return null;
    });
    await triggerRun({
      namespace: 'ns', store: store(), registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['good', 'bad'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT, inputGate,
    });
    expect(inputGate.commit).toHaveBeenCalledWith('good');
    expect(inputGate.discard).toHaveBeenCalledWith('bad');
    expect(inputGate.commit).not.toHaveBeenCalledWith('bad');
  });

  test('with the real InputGate: a failed investigation is retried next tick, a successful unchanged one is skipped, a changed input runs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const inputGate = new InputGate({ maxAgeMs: 6 * 3_600_000 });
    let input: unknown = { pods: ['a'] };
    let fail = true;
    const modelCalls: string[] = [];
    const runInvestigation = async (_k: string, ctx: { inputGate?: { unchanged(kind: string, data: unknown): boolean } }) => {
      if (ctx.inputGate?.unchanged('k', input)) return null;
      modelCalls.push(JSON.stringify(input));
      if (fail) throw new Error('truncated');
      return null;
    };
    const tick = () => triggerRun({
      namespace: 'ns', store: store(), registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['k'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT, inputGate,
    });
    await tick(); // fails
    await tick(); // same input: must be retried, not skipped
    expect(modelCalls).toHaveLength(2);
    fail = false;
    await tick(); // succeeds
    await tick(); // same input after success: skipped
    expect(modelCalls).toHaveLength(3);
    input = { pods: ['a', 'b'] };
    await tick(); // changed input: runs
    expect(modelCalls).toHaveLength(4);
  });

  test('the gate is handed to each investigation through its context', async () => {
    const inputGate = gate();
    const seen: unknown[] = [];
    await triggerRun({
      namespace: 'ns', store: store(), registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['k'], runInvestigation: async (_k, ctx) => (seen.push(ctx.inputGate), null) },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT, inputGate,
    });
    expect(seen[0]).toBe(inputGate);
  });

  test('once the daily cap is reached nothing is investigated, and the pause is recorded exactly once', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dailyBudget = new DailyBudget({ maxUsd: 1 });
    dailyBudget.record(5);
    const s = store();
    const runInvestigation = vi.fn(async () => null);
    const config = {
      namespace: 'ns', store: s, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['a', 'b', 'c'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT, dailyBudget,
    };

    const first = await triggerRun(config);
    const second = await triggerRun(config);

    expect(runInvestigation).not.toHaveBeenCalled();
    expect(first.inconclusive).toHaveLength(1); // one record, not one per investigation per tick
    expect(second.inconclusive).toHaveLength(0);
    const stored: Verdict[] = [];
    for await (const e of s.read()) stored.push((e.args as { verdict: Verdict }).verdict);
    expect(stored).toHaveLength(1);
    expect(stored[0].whatHappened).toContain('daily spend cap');
  });

  test('each run adds its estimated cost to the daily budget', async () => {
    const dailyBudget = new DailyBudget({ maxUsd: 100 });
    const record = vi.spyOn(dailyBudget, 'record');
    await triggerRun({
      namespace: 'ns', store: store(), registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['k'], runInvestigation: async () => null },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT, dailyBudget,
    });
    expect(record).toHaveBeenCalledTimes(1);
  });

  test('with neither guard configured, runs behave exactly as before', async () => {
    const runInvestigation = vi.fn(async () => null);
    const result = await triggerRun({
      namespace: 'ns', store: store(), registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['a', 'b'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    });
    expect(runInvestigation).toHaveBeenCalledTimes(2);
    expect(result.inconclusive).toHaveLength(0);
  });
});
