import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  ToolRegistry, createRunObserver, type AuditEntry, type AuditEntryInput, type AuditStore, type RunObserver, type Verdict,
} from '@orbital/core';
import { triggerRun, type RunConfig } from './run.js';
import { fakeLLMClient } from './test-helpers.js';

// A run the scheduler abandoned (past its deadline) may still settle later. Its AbortSignal is aborted, and from that
// moment it must not start new work, mark the rotation, append verdicts or deliver anything.

function memoryStore() {
  const entries: AuditEntry[] = [];
  const store = {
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

describe('triggerRun with an aborted signal (abandoned run)', () => {
  let observer: RunObserver;
  beforeAll(() => { observer = createRunObserver({ port: 0 }); });
  afterEach(() => { vi.restoreAllMocks(); });

  function harness(signal: AbortSignal, onInvestigate: () => void) {
    const { store, entries } = memoryStore();
    const marked: string[] = [];
    let flushed = 0;
    const deliveries: string[] = [];
    const fetchImpl = (async (_u: unknown, init?: { body?: string }) => {
      deliveries.push((JSON.parse(init!.body!) as Verdict).id);
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const client = fakeLLMClient({ inputTokens: 1, outputTokens: 1 }, 'stub-model');
    const config: RunConfig = {
      namespace: 'legacy', store, signal,
      registry: new ToolRegistry([{ name: 'list_pods', description: 'x', execute: async () => '{"pods":[]}' }]),
      runObserver: observer, triageClient: client, verdictClient: client,
      webhook: { url: 'http://hook.invalid/x', fetchImpl },
      recordTickSummary: true,
      scope: {
        mode: 'all', resolve: async () => ['ns-1', 'ns-2', 'ns-3'], maxNamespacesPerRun: 0,
        rotation: { order: (_o, ns) => ns, markVisited: (_o, ns) => { marked.push(ns); }, flush: () => { flushed++; } },
      },
      orbit: {
        kind: 'workloads', investigationKinds: ['kind-a'],
        runInvestigation: async () => { onInvestigate(); throw new Error('boom'); },
      },
    };
    return { config, entries, marked, deliveries, flushed: () => flushed };
  }

  test('already aborted: nothing is investigated, appended, marked, flushed or delivered', async () => {
    const ac = new AbortController();
    ac.abort();
    let investigated = 0;
    const h = harness(ac.signal, () => { investigated++; });
    const result = await triggerRun(h.config);
    expect(investigated).toBe(0);
    expect(h.entries).toEqual([]);
    expect(h.marked).toEqual([]);
    expect(h.flushed()).toBe(0);
    expect(h.deliveries).toEqual([]);
    expect(result.delivered).toEqual([]);
  });

  test('aborted while the first investigation runs: no Inconclusive append, no later namespace, no mark, no delivery, no tick', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ac = new AbortController();
    let investigated = 0;
    const h = harness(ac.signal, () => { investigated++; ac.abort(); });
    const result = await triggerRun(h.config);
    expect(investigated).toBe(1);
    expect(h.entries).toEqual([]);
    expect(h.marked).toEqual([]);
    expect(h.flushed()).toBe(0);
    expect(h.deliveries).toEqual([]);
    expect(result.delivered).toEqual([]);
  });

  test('a signal that is never aborted changes nothing (normal run appends, marks and flushes)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const ac = new AbortController();
    const h = harness(ac.signal, () => undefined);
    await triggerRun(h.config);
    expect(h.marked).toEqual(['ns-1', 'ns-2', 'ns-3']);
    expect(h.flushed()).toBe(1);
    expect(h.entries.length).toBeGreaterThan(3); // 3 Inconclusive verdicts + the tick
  });
});
