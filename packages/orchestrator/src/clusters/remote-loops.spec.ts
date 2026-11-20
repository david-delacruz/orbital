import { describe, expect, test, vi } from 'vitest';
import { CompositeDailyBudget, DailyBudget, parseVerdictFromEntry, type AuditEntry, type AuditStore, type RemoteClusterConfig } from '@orbital/core';
import type { KubeConfig } from '@kubernetes/client-node';
import { assembleRemoteCluster, buildRemoteScopeFields, planRemoteLoops, remoteRotationPath } from './remote-loops.js';
import { fakeLLMClient } from '../test-helpers.js';

const cluster = (over: Partial<RemoteClusterConfig> = {}): RemoteClusterConfig => ({
  name: 'remote-b', displayName: 'remote-b', server: 'https://172.18.0.3:6443', credentialsDir: '/c/b',
  namespaces: ['orbital-evals'], scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3_600_000, ...over,
});

describe('planRemoteLoops', () => {
  test('four orbits per cluster, offset by the cluster delay plus the orbit stagger', () => {
    const plan = planRemoteLoops([cluster({ scheduleOffsetMs: 300_000 })], 30_000);
    expect(plan).toEqual([
      { label: 'workloads@remote-b', cluster: 'remote-b', orbit: 'workloads', delayMs: 300_000 },
      { label: 'network@remote-b', cluster: 'remote-b', orbit: 'network', delayMs: 330_000 },
      { label: 'identity@remote-b', cluster: 'remote-b', orbit: 'identity', delayMs: 360_000 },
      { label: 'posture@remote-b', cluster: 'remote-b', orbit: 'posture', delayMs: 390_000 },
    ]);
  });

  test('the number of namespaces does not multiply the loops (multi-namespace runs iterate inside one run)', () => {
    expect(planRemoteLoops([cluster({ namespaces: ['a', 'b', 'c', 'd', 'e'] })], 0)).toHaveLength(4);
  });

  test('no clusters, no loops; two clusters, eight, in cluster order', () => {
    expect(planRemoteLoops([], 30_000)).toEqual([]);
    const plan = planRemoteLoops([cluster(), cluster({ name: 'remote-c' })], 0);
    expect(plan.map((p) => p.label)).toEqual([
      'workloads@remote-b', 'network@remote-b', 'identity@remote-b', 'posture@remote-b',
      'workloads@remote-c', 'network@remote-c', 'identity@remote-c', 'posture@remote-c',
    ]);
  });
});

describe('remoteRotationPath', () => {
  test('defaults next to the local rotation file and is per cluster', () => {
    expect(remoteRotationPath({}, 'remote-b')).toBe('/data/scope-rotation-remote-b.json');
    expect(remoteRotationPath({ ORBITAL_SCOPE_ROTATION_STATE_PATH: '/x/rot.json' }, 'remote-b')).toBe('/x/rot-remote-b.json');
    expect(remoteRotationPath({ ORBITAL_SCOPE_ROTATION_STATE_PATH: '/x/rot' }, 'remote-b')).toBe('/x/rot-remote-b');
  });
});

describe('buildRemoteScopeFields (composes with the multi-namespace clamp and budget deferral, ADR 0011/0013)', () => {
  const rotation = { order: (_o: string, ns: string[]) => ns, markVisited: vi.fn() };
  const createRotation = vi.fn((_p: string) => rotation);

  test('one namespace: the legacy single-namespace path, no scope, the configured per-run cap passes through', () => {
    const f = buildRemoteScopeFields(cluster(), { ORBITAL_MAX_USD_PER_RUN: '0.5' }, createRotation);
    expect(f).toMatchObject({ namespace: 'orbital-evals', maxUsdPerRun: 0.5 });
    expect(f.scope).toBeUndefined();
  });

  test('Fable review SHOULD: one namespace: a per-run cap above the cluster\'s own daily cap is clamped to it (and an unset one defaults to it)', () => {
    const c = cluster({ maxUsdPerDay: 0.2 });
    expect(buildRemoteScopeFields(c, { ORBITAL_MAX_USD_PER_RUN: '0.5' }, createRotation).maxUsdPerRun).toBe(0.2);
    expect(buildRemoteScopeFields(c, { ORBITAL_MAX_USD_PER_RUN: '0.1' }, createRotation).maxUsdPerRun).toBe(0.1);
    expect(buildRemoteScopeFields(c, {}, createRotation).maxUsdPerRun).toBe(0.2);
  });

  test('several namespaces: a list scope with its own rotation, the default K and a clamp from the CLUSTER cap', async () => {
    createRotation.mockClear();
    const f = buildRemoteScopeFields(cluster({ namespaces: ['a', 'b', 'c'], maxUsdPerDay: 2 }), { ORBITAL_MAX_USD_PER_DAY: '10' }, createRotation);
    expect(f.scope).toMatchObject({ mode: 'list', maxNamespacesPerRun: 10, maxRunMs: 60_000, rotation });
    expect(await f.scope!.resolve()).toEqual(['a', 'b', 'c']);
    expect(createRotation).toHaveBeenCalledWith('/data/scope-rotation-remote-b.json');
    // 2 USD/day / (4 ticks * 4 orbits): the cluster's share, not the global one.
    expect(f.maxUsdPerRun).toBeCloseTo(0.125, 10);
  });

  test('an explicit lower per-run cap wins over the clamp; K, ticks and run seconds come from env', () => {
    const f = buildRemoteScopeFields(
      cluster({ namespaces: ['a', 'b'], maxUsdPerDay: 2 }),
      { ORBITAL_MAX_USD_PER_RUN: '0.05', ORBITAL_MAX_NAMESPACES_PER_RUN: '3', ORBITAL_DAILY_CAP_MIN_TICKS: '2', ORBITAL_MAX_RUN_SECONDS: '30' },
      createRotation,
    );
    expect(f.maxUsdPerRun).toBe(0.05);
    expect(f.scope).toMatchObject({ maxNamespacesPerRun: 3, maxRunMs: 30_000 });
    const g = buildRemoteScopeFields(cluster({ namespaces: ['a', 'b'], maxUsdPerDay: 2 }), { ORBITAL_DAILY_CAP_MIN_TICKS: '2' }, createRotation);
    expect(g.maxUsdPerRun).toBeCloseTo(0.25, 10);
  });

  test('a resolve that returns a copy cannot mutate the configured list', async () => {
    const cfg = cluster({ namespaces: ['a', 'b'] });
    const f = buildRemoteScopeFields(cfg, {}, createRotation);
    (await f.scope!.resolve()).push('zzz');
    expect(cfg.namespaces).toEqual(['a', 'b']);
  });
});

function memoryStore() {
  const entries: AuditEntry[] = [];
  const store: AuditStore = {
    async append(input) { const e = { ...input, seq: entries.length + 1, hash: 'h', prevHash: 'p' } as AuditEntry; entries.push(e); return e; },
    read() { return (async function* () { yield* entries; })(); },
    async verifyChain() { return { valid: true }; },
  };
  return { store, entries };
}

describe('assembleRemoteCluster', () => {
  const kc = { fake: 'kubeconfig' } as unknown as KubeConfig;
  const registries = { workloads: { r: 'w' }, network: { r: 'n' }, identity: { r: 'i' }, posture: { r: 'p' } } as never;

  function setup(
    cfg: RemoteClusterConfig,
    listPods: () => Promise<unknown> = async () => ({ items: [] }),
    agentClients?: Parameters<typeof assembleRemoteCluster>[1]['agentClients'],
  ) {
    const { store, entries } = memoryStore();
    const global = new DailyBudget({ maxUsd: 10 });
    const client = fakeLLMClient();
    const buildKubeConfig = vi.fn(() => kc);
    const buildRegistries = vi.fn(() => registries);
    const listNamespacedPod = vi.fn(listPods);
    const out = assembleRemoteCluster(cfg, {
      env: {}, store, dailyBudget: global, staggerMs: 1000,
      shared: { namespace: 'local-ns', triageClient: client, verdictClient: client, store, registry: {} as never, kubeProbe: async () => 'ok' },
      ...(agentClients ? { agentClients } : {}),
      buildKubeConfig, buildRegistries, createProbeCore: () => ({ listNamespacedPod }),
      readExpiry: () => null, createRotation: () => ({ order: (_o: string, n: string[]) => n, markVisited: () => {} }),
    });
    return { out, entries, global, buildKubeConfig, buildRegistries, listNamespacedPod, store };
  }

  test('builds the KubeConfig and the four registries from the remote cluster only, once', () => {
    const { out, buildKubeConfig, buildRegistries } = setup(cluster());
    expect(buildKubeConfig).toHaveBeenCalledTimes(1);
    expect(buildRegistries).toHaveBeenCalledWith(kc);
    expect(out.entries.map((e) => (e.config.registry as unknown as { r: string }).r)).toEqual(['w', 'n', 'i', 'p']);
  });

  test('each entry runs against the cluster behind one shared gate, never with the local API probe', () => {
    const { out } = setup(cluster({ scheduleOffsetMs: 5000 }));
    expect(out.entries.map((e) => e.label)).toEqual(['workloads@remote-b', 'network@remote-b', 'identity@remote-b', 'posture@remote-b']);
    expect(out.entries.map((e) => e.delayMs)).toEqual([5000, 6000, 7000, 8000]);
    for (const e of out.entries) {
      expect(e.config.cluster).toEqual({ id: 'remote-b', gate: out.gate });
      expect(e.config.kubeProbe).toBeUndefined();
      expect(e.config.namespace).toBe('orbital-evals');
      expect(e.config.scope).toBeUndefined();
    }
    expect(out.entries[0]!.config.orbit).toBeUndefined(); // workloads uses the default dispatcher
    expect(out.entries.slice(1).map((e) => e.config.orbit!.kind)).toEqual(['network', 'identity', 'posture']);
  });

  test('per-agent model clients (ADR 0017) replace the shared pair only for the agents that have one', () => {
    const networkTriage = fakeLLMClient();
    const networkVerdict = fakeLLMClient();
    const { out } = setup(cluster(), undefined, { network: { triageClient: networkTriage, verdictClient: networkVerdict } });
    const [workloads, network, identity] = out.entries;
    expect(network!.config.triageClient).toBe(networkTriage);
    expect(network!.config.verdictClient).toBe(networkVerdict);
    expect(workloads!.config.verdictClient).not.toBe(networkVerdict);
    expect(identity!.config.triageClient).toBe(workloads!.config.triageClient);
  });

  test('a multi-namespace cluster gets a list scope on every entry and the clamped per-run cap', () => {
    const { out } = setup(cluster({ namespaces: ['a', 'b'], maxUsdPerDay: 2 }));
    for (const e of out.entries) {
      expect(e.config.scope?.mode).toBe('list');
      expect(e.config.maxUsdPerRun).toBeCloseTo(0.125, 10);
    }
  });

  test("the cluster budget is a composite of the global cap and the cluster's own cap", () => {
    const { out, global } = setup(cluster({ maxUsdPerDay: 1 }));
    const budget = out.entries[0]!.config.dailyBudget!;
    expect(budget).toBeInstanceOf(CompositeDailyBudget);
    expect(out.entries.every((e) => e.config.dailyBudget === budget)).toBe(true);
    budget.record(1);
    expect(budget.exhausted()).toBe(true); // the cluster cap
    expect(global.exhausted()).toBe(false); // the local cluster keeps its reserve
    expect(global.spentToday()).toBe(1);
  });

  test('the gate probes the first watched namespace through the remote core client with limit 1', async () => {
    const { out, listNamespacedPod } = setup(cluster({ namespaces: ['first', 'second'] }));
    expect(await out.gate.ready()).toBe(true);
    expect(listNamespacedPod).toHaveBeenCalledWith({ namespace: 'first', limit: 1 });
  });

  test('a failing probe closes the gate and writes ONE stamped reachability record through the evidence log', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { out, entries } = setup(cluster(), async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); });
    expect(await out.gate.ready()).toBe(false);
    expect(entries).toHaveLength(1);
    const record = parseVerdictFromEntry(entries[0]!);
    expect(record).toMatchObject({ cluster: 'remote-b', status: 'Inconclusive' });
    expect(record.id).toMatch(/^VRD-inconclusive-remote-b-cluster-reachability-/);
    expect(record.whatHappened).toContain('No answer from the API server');
    expect(record.whatHappened).not.toContain('ECONNREFUSED');
    vi.restoreAllMocks();
  });

  test('two clusters get independent gates and budgets', () => {
    const a = setup(cluster());
    const b = setup(cluster({ name: 'remote-c' }));
    expect(a.out.gate).not.toBe(b.out.gate);
    expect(a.out.entries[0]!.config.dailyBudget).not.toBe(b.out.entries[0]!.config.dailyBudget);
  });
});
