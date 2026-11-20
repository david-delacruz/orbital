import type { KubeConfig } from '@kubernetes/client-node';
import {
  appendVerdict, clusterScopedStore, CompositeDailyBudget, DailyBudget, effectiveMaxUsdPerRun, readTokenExpiry,
  type AuditStore, type RemoteClusterConfig,
} from '@orbital/core';
import { createKubeClients } from '@orbital/orbit-workloads';
import { runNetworkInvestigation } from '@orbital/orbit-network';
import { runIdentityInvestigation } from '@orbital/orbit-identity';
import { runPostureInvestigation } from '@orbital/orbit-posture';
import { envNumber } from '../env-number.js';
import { IDENTITY_ORBIT, NETWORK_ORBIT, POSTURE_ORBIT } from '../orbit-registry.js';
import { buildOrbitRegistries } from '../orbit-registries.js';
import { buildClusterReachabilityRecord, type RunConfig } from '../run.js';
import { ClusterGate } from './cluster-gate.js';
import { buildRemoteKubeConfig } from './remote-kubeconfig.js';

export const REMOTE_ORBITS = ['workloads', 'network', 'identity', 'posture'] as const;
export type RemoteOrbit = (typeof REMOTE_ORBITS)[number];

export interface RemoteLoopPlan {
  label: string;
  cluster: string;
  orbit: RemoteOrbit;
  delayMs: number;
}

/** The orbit loops a remote cluster adds: four per cluster, whatever its namespace count (a multi-namespace
 *  cluster iterates its namespaces inside one run, ADR 0011), each delayed by the cluster's offset plus the
 *  orbit stagger so remote loops do not start with the local ones. */
export function planRemoteLoops(clusters: ReadonlyArray<Pick<RemoteClusterConfig, 'name' | 'scheduleOffsetMs'>>, staggerMs: number): RemoteLoopPlan[] {
  return clusters.flatMap((c) =>
    REMOTE_ORBITS.map((orbit, i) => ({
      label: `${orbit}@${c.name}`, cluster: c.name, orbit, delayMs: c.scheduleOffsetMs + i * staggerMs,
    })));
}

/** Rotation state is per cluster (it is keyed by orbit and namespace, and two clusters may share a namespace
 *  name): `<local file>-<cluster>.json`. */
export function remoteRotationPath(env: Record<string, string | undefined>, cluster: string): string {
  const base = env.ORBITAL_SCOPE_ROTATION_STATE_PATH || '/data/scope-rotation.json';
  return base.endsWith('.json') ? `${base.slice(0, -'.json'.length)}-${cluster}.json` : `${base}-${cluster}`;
}

type Scope = NonNullable<RunConfig['scope']>;

export interface RemoteScopeFields {
  namespace: string;
  scope?: Scope;
  maxUsdPerRun: number | undefined;
}

/** The scope-dependent RunConfig fields of one remote cluster (the remote twin of buildScopeRunFields). One
 *  namespace keeps the legacy single-namespace path. Several namespaces use the landed multi-namespace machinery
 *  of ADR 0011 (`list` mode, aggregated ticks, rotation, budget deferral), and the per-run cap is clamped to the
 *  orbit's share of THIS CLUSTER's daily cap, because a multi-namespace tick spends across all of them. */
export function buildRemoteScopeFields(
  cfg: RemoteClusterConfig,
  env: Record<string, string | undefined>,
  createRotation: (statePath: string) => Scope['rotation'],
): RemoteScopeFields {
  const configuredRunCap = envNumber(env, 'ORBITAL_MAX_USD_PER_RUN');
  if (cfg.namespaces.length === 1) {
    // A run can never be allowed more than the cluster's whole daily cap.
    return { namespace: cfg.namespaces[0]!, maxUsdPerRun: Math.min(configuredRunCap ?? cfg.maxUsdPerDay, cfg.maxUsdPerDay) };
  }
  const namespaces = [...cfg.namespaces];
  const scope: Scope = {
    mode: 'list',
    resolve: async () => [...namespaces],
    rotation: createRotation(remoteRotationPath(env, cfg.name)),
    maxNamespacesPerRun: envNumber(env, 'ORBITAL_MAX_NAMESPACES_PER_RUN') ?? 10,
    maxRunMs: (envNumber(env, 'ORBITAL_MAX_RUN_SECONDS')
      ?? Math.max(60, 0.8 * ((envNumber(env, 'ORBITAL_SCHEDULE_INTERVAL_MS') ?? 60_000) / 1000))) * 1000,
  };
  const maxUsdPerRun = effectiveMaxUsdPerRun({
    maxUsdPerRun: configuredRunCap,
    maxUsdPerDay: cfg.maxUsdPerDay,
    dailyCapMinTicks: envNumber(env, 'ORBITAL_DAILY_CAP_MIN_TICKS') ?? 4,
    orbitCount: REMOTE_ORBITS.length,
    multi: true,
  });
  // `namespace` is unused when `scope` is set; a placeholder keeps the type (as for the local multi scope).
  return { namespace: '*', scope, maxUsdPerRun };
}

export interface RemoteLoopEntry extends RemoteLoopPlan {
  config: RunConfig;
}

export interface AssembledCluster {
  gate: ClusterGate;
  entries: RemoteLoopEntry[];
}

export interface AssembleRemoteDeps {
  env: Record<string, string | undefined>;
  /** The one evidence log; remote records are stamped through clusterScopedStore. */
  store: AuditStore;
  /** The global daily budget; the cluster's own cap is added inside it (composite). */
  dailyBudget: DailyBudget;
  staggerMs: number;
  /** The fields every local run config shares (model clients, observer, input gate, delivery, ...). The
   *  scope, namespace, registry, orbit, budget and API probe are replaced for the remote cluster. */
  shared: Partial<RunConfig> & Pick<RunConfig, 'triageClient' | 'verdictClient' | 'store'>;
  createRotation: (statePath: string) => Scope['rotation'];
  /** Per-agent model clients (ADR 0017); an orbit missing here keeps the shared clients. */
  agentClients?: Partial<Record<RemoteOrbit, Pick<RunConfig, 'triageClient' | 'verdictClient'>>>;
  buildKubeConfig?: (cfg: RemoteClusterConfig) => KubeConfig;
  buildRegistries?: (kc: KubeConfig) => ReturnType<typeof buildOrbitRegistries>;
  createProbeCore?: (kc: KubeConfig) => { listNamespacedPod(args: { namespace: string; limit: number }): Promise<unknown> };
  readExpiry?: (cfg: RemoteClusterConfig) => Date | null;
  now?: () => number;
}

const ORBIT_OVERRIDE = {
  workloads: undefined,
  network: { ...NETWORK_ORBIT, runInvestigation: runNetworkInvestigation },
  identity: { ...IDENTITY_ORBIT, runInvestigation: runIdentityInvestigation },
  posture: { ...POSTURE_ORBIT, runInvestigation: runPostureInvestigation },
} satisfies Record<RemoteOrbit, RunConfig['orbit']>;

/** Everything one remote cluster needs at runtime (ADR 0013): its own KubeConfig (the only credential path), its
 *  four orbit registries, its reachability gate (probe = a one-item pod list in the first watched namespace with
 *  the remote credential and CA), its composite budget, and the run config of each of its four loops. */
export function assembleRemoteCluster(cfg: RemoteClusterConfig, deps: AssembleRemoteDeps): AssembledCluster {
  const kc = (deps.buildKubeConfig ?? buildRemoteKubeConfig)(cfg);
  const registries = (deps.buildRegistries ?? buildOrbitRegistries)(kc);
  const probeCore = (deps.createProbeCore ?? ((c: KubeConfig) => createKubeClients({ kubeConfig: c }).core))(kc);
  const clusterStore = clusterScopedStore(deps.store, cfg.name);
  const gate = new ClusterGate({
    cluster: cfg,
    probe: () => probeCore.listNamespacedPod({ namespace: cfg.namespaces[0]!, limit: 1 }).then(() => undefined),
    readExpiry: () => (deps.readExpiry ?? ((c) => readTokenExpiry(`${c.credentialsDir}/token`)))(cfg),
    onTransition: async (health) => {
      await appendVerdict(
        clusterStore,
        buildClusterReachabilityRecord(cfg.name, cfg.namespaces[0]!, health.message ?? health.state, new Date().toISOString()),
      );
    },
    now: deps.now,
  });
  const budget = new CompositeDailyBudget(deps.dailyBudget, new DailyBudget({ maxUsd: cfg.maxUsdPerDay }));
  const fields = buildRemoteScopeFields(cfg, deps.env, deps.createRotation);
  const entries = planRemoteLoops([cfg], deps.staggerMs).map((plan): RemoteLoopEntry => ({
    ...plan,
    config: {
      ...deps.shared,
      ...deps.agentClients?.[plan.orbit],
      namespace: fields.namespace,
      scope: fields.scope,
      maxUsdPerRun: fields.maxUsdPerRun,
      dailyBudget: budget,
      registry: registries[plan.orbit],
      orbit: ORBIT_OVERRIDE[plan.orbit],
      // The local API probe says nothing about this cluster; the gate already probed it.
      kubeProbe: undefined,
      cluster: { id: cfg.name, gate },
    },
  }));
  return { gate, entries };
}
