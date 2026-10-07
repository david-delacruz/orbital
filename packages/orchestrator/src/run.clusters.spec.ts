import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CompositeDailyBudget, DailyBudget, JsonlAuditStore, ToolRegistry, appendVerdict, createRunObserver, parseTickSummaryFromEntry,
  parseVerdictFromEntry, scopeFingerprint, type AuditEntry, type RunObserver, type Verdict,
} from '@orbital/core';
import { buildClusterReachabilityRecord, triggerRun, type RunConfig } from './run.js';
import { fakeLLMClient } from './test-helpers.js';

const NOW = '2026-10-08T12:00:00.000Z';
const REGISTRY = new ToolRegistry();

function verdictFor(id: string, pod: string, over: Partial<Verdict> = {}): Verdict {
  return {
    id, severity: 'LOW', confidence: 1, confidenceRationale: '', status: 'Open', issuedAt: NOW, title: id, whatHappened: '',
    timeline: [], evidence: [], checked: [],
    recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: { namespace: 'orbital-evals', pod }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [], ...over,
  };
}
const ACTION = { type: 'DeleteResource', resourceKind: 'RoleBinding', name: 'grant-admin', namespace: 'orbital-evals' } as const;

describe('triggerRun with a cluster (ADR 0013)', () => {
  const files: string[] = [];
  let observer: RunObserver;
  beforeAll(() => { observer = createRunObserver({ port: 0 }); });
  afterEach(() => {
    for (const f of files) { fs.rmSync(f, { force: true }); fs.rmSync(`${f}.lock`, { force: true }); }
    files.length = 0;
    vi.restoreAllMocks();
  });

  const makeStore = () => {
    const filePath = path.join(os.tmpdir(), `orch-clusters-${Date.now()}-${Math.random()}.jsonl`);
    files.push(filePath);
    return new JsonlAuditStore(filePath);
  };
  const entriesOf = async (store: JsonlAuditStore): Promise<AuditEntry[]> => {
    const out: AuditEntry[] = [];
    for await (const e of store.read()) out.push(e);
    return out;
  };
  const gateSpy = () => {
    const keys: string[] = [];
    return {
      keys,
      gate: {
        unchanged: (kind: string) => { keys.push(`unchanged:${kind}`); return false; },
        commit: (kind: string) => { keys.push(`commit:${kind}`); },
        discard: (kind: string) => { keys.push(`discard:${kind}`); },
      },
    };
  };

  function base(over: Partial<RunConfig> & Pick<RunConfig, 'store'>): RunConfig {
    const client = fakeLLMClient();
    return { namespace: 'orbital-evals', registry: REGISTRY, triageClient: client, verdictClient: client, runObserver: observer, now: () => NOW, ...over };
  }

  test('1 local (no cluster): store reference, bare gate keys and legacy Inconclusive ids are unchanged', async () => {
    const store = makeStore();
    const seen: { store?: unknown } = {};
    const { gate, keys } = gateSpy();
    await triggerRun(base({
      store, inputGate: gate,
      orbit: {
        kind: 'fake', investigationKinds: ['kind-a'],
        runInvestigation: async (_k, ctx) => { seen.store = ctx.store; ctx.inputGate?.unchanged('kind-a', {}); throw new Error('boom'); },
      },
    }));
    expect(seen.store).toBe(store);
    expect(keys).toEqual(['unchanged:kind-a', 'discard:kind-a']);
    const [entry] = await entriesOf(store);
    expect(parseVerdictFromEntry(entry!)).toMatchObject({ id: `VRD-inconclusive-kind-a-${NOW}` });
    expect('cluster' in parseVerdictFromEntry(entry!)).toBe(false);
  });

  test('2 closed gate: skipped with no investigation, no model call, no append, no spend; a local run in the same test is unaffected', async () => {
    const store = makeStore();
    const append = vi.spyOn(store, 'append');
    const chat = vi.fn(async () => ({ content: [], usage: { inputTokens: 0, outputTokens: 0 }, stopReason: 'end_turn' as const }));
    const client = { ...fakeLLMClient(), chat };
    const runInvestigation = vi.fn(async () => null);
    const record = vi.fn();
    const result = await triggerRun(base({
      store, triageClient: client, verdictClient: client, recordTickSummary: true,
      dailyBudget: { exhausted: () => false, announceExhaustion: () => true, record, spentToday: () => 0 },
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
      cluster: { id: 'remote-b', gate: { ready: async () => false } },
    }));
    expect(result).toMatchObject({ skipped: 'cluster-unavailable', delivered: [], inconclusive: [], totalCostUsd: 0 });
    expect(runInvestigation).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();

    const local = await triggerRun(base({
      store, orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation: async () => null },
    }));
    expect(local.skipped).toBeUndefined();
  });

  test('3 open gate: delivered verdicts carry the cluster, lose remediationAction and get a scoped fingerprint', async () => {
    const store = makeStore();
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;
    const result = await triggerRun(base({
      store, webhook: { url: 'http://hook.invalid', fetchImpl },
      orbit: {
        kind: 'fake', investigationKinds: ['kind-a'],
        runInvestigation: async () => verdictFor('VRD-1', 'p1', { remediationAction: ACTION, fingerprint: 'fp-abc123abc123' }),
      },
      cluster: { id: 'remote-b', gate: { ready: async () => true } },
    }));
    expect(result.delivered).toEqual([{ investigationKind: 'kind-a', verdictId: 'VRD-1' }]);
    expect(bodies).toHaveLength(1);
    const sent = bodies[0] as Verdict;
    expect(sent.cluster).toBe('remote-b');
    expect('remediationAction' in sent).toBe(false);
    expect(sent.fingerprint).toBe(scopeFingerprint('fp-abc123abc123', 'remote-b'));
  });

  test('4 tracer bullet: a remote investigation self-appends a stamped verdict to a real store, the tick is stamped, and the chain verifies', async () => {
    const store = makeStore();
    await triggerRun(base({
      store, recordTickSummary: true,
      orbit: {
        kind: 'workloads', investigationKinds: ['kind-a'],
        runInvestigation: async (_k, ctx) => {
          const v = verdictFor('VRD-REMOTE-1', 'p1', { remediationAction: ACTION });
          await appendVerdict(ctx.store, v);
          return v;
        },
      },
      cluster: { id: 'remote-b', gate: { ready: async () => true } },
    }));
    const entries = await entriesOf(store);
    const verdictEntry = entries.find((e) => e.tool === 'verdict.append')!;
    const stored = parseVerdictFromEntry(verdictEntry);
    expect(stored.cluster).toBe('remote-b');
    expect('remediationAction' in stored).toBe(false);
    const tick = parseTickSummaryFromEntry(entries.find((e) => e.tool === 'orbital.tick')!)!;
    expect(tick.cluster).toBe('remote-b');
    expect(tick.kubeApi).toBe('ok'); // the gate's probe just succeeded; the local API probe is never used for a remote cluster
    expect(await store.verifyChain()).toMatchObject({ valid: true });
  });

  test('4b a local tick is written without any cluster key', async () => {
    const store = makeStore();
    await triggerRun(base({
      store, recordTickSummary: true,
      orbit: { kind: 'workloads', investigationKinds: ['kind-a'], runInvestigation: async () => null },
    }));
    const tick = (await entriesOf(store)).find((e) => e.tool === 'orbital.tick')!;
    expect('cluster' in tick.args).toBe(false);
  });

  test('5 a remote Inconclusive carries the cluster in its id and its stamp, in the store and in the result', async () => {
    const store = makeStore();
    const result = await triggerRun(base({
      store,
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation: async () => { throw new Error('boom'); } },
      cluster: { id: 'remote-b', gate: { ready: async () => true } },
    }));
    expect(result.inconclusive).toEqual([{ investigationKind: 'kind-a', verdictId: `VRD-inconclusive-remote-b-kind-a-${NOW}`, reason: 'error' }]);
    const stored = parseVerdictFromEntry((await entriesOf(store))[0]!);
    expect(stored).toMatchObject({ id: `VRD-inconclusive-remote-b-kind-a-${NOW}`, cluster: 'remote-b' });
  });

  test('6 the input gate is scoped to the cluster and namespace for a remote run', async () => {
    const store = makeStore();
    const { gate, keys } = gateSpy();
    const received: string[] = [];
    const wrapped = {
      unchanged: (kind: string, data: unknown, force?: boolean) => { received.push(`unchanged:${kind}`); return gate.unchanged(kind) && !!data && !!force; },
      commit: (kind: string) => { received.push(`commit:${kind}`); gate.commit(kind); },
      discard: (kind: string) => { received.push(`discard:${kind}`); gate.discard(kind); },
    };
    await triggerRun(base({
      store, inputGate: wrapped,
      orbit: {
        kind: 'fake', investigationKinds: ['kind-a', 'kind-b'],
        runInvestigation: async (kind, ctx) => { ctx.inputGate?.unchanged(kind, { a: 1 }); if (kind === 'kind-b') throw new Error('x'); return null; },
      },
      cluster: { id: 'remote-b', gate: { ready: async () => true } },
    }));
    expect(received).toEqual([
      'unchanged:remote-b/orbital-evals/kind-a', 'commit:remote-b/orbital-evals/kind-a',
      'unchanged:remote-b/orbital-evals/kind-b', 'discard:remote-b/orbital-evals/kind-b',
    ]);
    expect(keys.length).toBe(4);
  });

  test('6b a multi-namespace remote run scopes the gate as <cluster>/<namespace>/<kind>', async () => {
    const store = makeStore();
    const received: string[] = [];
    const wrapped = {
      unchanged: (kind: string) => { received.push(kind); return false; },
      commit: () => {}, discard: () => {},
    };
    await triggerRun(base({
      store, inputGate: wrapped,
      scope: {
        mode: 'list', resolve: async () => ['ns-a', 'ns-b'], maxNamespacesPerRun: 0,
        rotation: { order: (_o, n) => n, markVisited: () => {} },
      },
      orbit: { kind: 'fake', investigationKinds: ['k'], runInvestigation: async (kind, ctx) => { ctx.inputGate?.unchanged(kind, {}); return null; } },
      cluster: { id: 'remote-b', gate: { ready: async () => true } },
    }));
    expect(received).toEqual(['remote-b/ns-a/k', 'remote-b/ns-b/k']);
  });

  test('7 a remote cluster budget at its cap pauses only that cluster: one announcement, no investigation', async () => {
    const store = makeStore();
    const global = new DailyBudget({ maxUsd: 10 });
    const remoteCap = new DailyBudget({ maxUsd: 0.5 });
    remoteCap.record(0.5);
    const budget = new CompositeDailyBudget(global, remoteCap);
    const runInvestigation = vi.fn(async () => null);
    const config = base({
      store, dailyBudget: budget, orbit: { kind: 'fake', investigationKinds: ['kind-a', 'kind-b'], runInvestigation },
      cluster: { id: 'remote-b', gate: { ready: async () => true } },
    });
    const first = await triggerRun(config);
    expect(runInvestigation).not.toHaveBeenCalled();
    expect(first.inconclusive).toHaveLength(1);
    expect(first.inconclusive[0]).toMatchObject({ reason: 'budget' });
    expect(parseVerdictFromEntry((await entriesOf(store))[0]!).cluster).toBe('remote-b');
    expect((await triggerRun(config)).inconclusive).toHaveLength(0); // announced once per day
    expect(global.exhausted()).toBe(false); // the local cluster still has its reserve

    const localRun = vi.fn(async () => null);
    await triggerRun(base({ store, dailyBudget: global, orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation: localRun } }));
    expect(localRun).toHaveBeenCalledTimes(1);
  });

  test('8 spend of a remote run is recorded against both the cluster cap and the global cap', async () => {
    const store = makeStore();
    const global = new DailyBudget({ maxUsd: 10 });
    const remoteCap = new DailyBudget({ maxUsd: 5 });
    const client = fakeLLMClient({ inputTokens: 1_000_000, outputTokens: 0 });
    await triggerRun(base({
      store, triageClient: client, verdictClient: client, dailyBudget: new CompositeDailyBudget(global, remoteCap),
      orbit: {
        kind: 'fake', investigationKinds: ['kind-a'],
        runInvestigation: async (_k, ctx) => { await ctx.verdictClient.chat({ system: '', messages: [], maxTokens: 1 } as never); return null; },
      },
      cluster: { id: 'remote-b', gate: { ready: async () => true } },
    }));
    expect(remoteCap.spentToday()).toBeGreaterThan(0);
    expect(global.spentToday()).toBeCloseTo(remoteCap.spentToday());
  });
});

describe('buildClusterReachabilityRecord', () => {
  test('is a schema-valid stamped Inconclusive from the Orchestrator with the fixed message and no error text', () => {
    const rec = buildClusterReachabilityRecord('remote-b', 'orbital-evals', 'No answer from the API server (network path, firewall, or Tailscale ACL).', NOW);
    expect(rec).toMatchObject({
      id: `VRD-inconclusive-remote-b-cluster-reachability-${NOW}`, cluster: 'remote-b', status: 'Inconclusive',
      affectedAsset: { namespace: 'orbital-evals' },
    });
    expect(rec.timeline[0]!.orbit).toBe('Orchestrator');
    expect(rec.whatHappened).toContain('cluster-reachability');
    expect(rec.whatHappened).toContain('No answer from the API server');
    expect('remediationAction' in rec).toBe(false);
  });

  test('two records in the same millisecond for different clusters have distinct ids', () => {
    const a = buildClusterReachabilityRecord('remote-b', 'ns', 'm', NOW);
    const b = buildClusterReachabilityRecord('remote-c', 'ns', 'm', NOW);
    expect(a.id).not.toBe(b.id);
  });
});
