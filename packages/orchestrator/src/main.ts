import { fileURLToPath } from 'node:url';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import {
  DailyBudget, InputGate, JsonlAuditStore, createRunObserver, effectiveMaxUsdPerRun, formatScope, isMultiNamespace,
  parseWatchScopeEnv, resolveNamespaces, type AuditAppender, type LiveNamespace,
} from '@orbital/core';
import {
  createKubeClients, createWorkloadsTrustedRegistry,
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import {
  createKubeClients as createNetworkKubeClients, createNetworkTrustedRegistry,
  createListNetworkPoliciesTool, createListServicesTool, runNetworkInvestigation,
} from '@orbital/orbit-network';
import {
  createKubeClients as createIdentityKubeClients, createIdentityTrustedRegistry,
  createListPodsTool as createIdentityListPodsTool, createListRoleBindingsTool as createIdentityListRoleBindingsTool,
  createListClusterRoleBindingsTool as createIdentityListClusterRoleBindingsTool,
  createListRolesTool, createListClusterRolesTool, runIdentityInvestigation,
} from '@orbital/orbit-identity';
import {
  createKubeClients as createPostureKubeClients, createPostureTrustedRegistry,
  createListPodsTool as createPostureListPodsTool, createListRoleBindingsTool as createPostureListRoleBindingsTool,
  createListRolesTool as createPostureListRolesTool, createListClusterRolesTool as createPostureListClusterRolesTool,
  createListNetworkPoliciesTool as createPostureListNetworkPoliciesTool, runPostureInvestigation,
} from '@orbital/orbit-posture';
// Imported directly from their source modules (not via './index.js') so unit tests can
// vi.spyOn(runModule, 'triggerRun') / vi.spyOn(schedulerModule, 'startScheduler') and have the
// spy actually observed by the code below -- re-export bindings through a barrel file are not
// reliably interceptable the same way (see scheduler.spec.ts for the same direct-import pattern).
import { triggerRun, type RunConfig } from './run.js';
import { ScanService } from './scan.js';
import { startScheduler, type SchedulerHandle } from './scheduler.js';
import {
  loadPolicyArtifact, loadNetworkPolicyArtifact, loadIdentityPolicyArtifact, loadPosturePolicyArtifact,
  optionalNumericEnv,
} from './load-config.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';
import { NETWORK_ORBIT, IDENTITY_ORBIT, POSTURE_ORBIT } from './orbit-registry.js';
import { readModelConfig, describeModelConfig } from './model-config.js';
import { buildModelClients } from './model-clients.js';
import { registerModelPricing } from './model-pricing.js';
import { createNamespaceLister } from './scope/namespace-lister.js';
import { RotationStore } from './scope/rotation-store.js';
import { createApiServerCheck, createKubeProbe } from './kube-probe.js';
import type { ApiServerStatus } from '@orbital/core';

const DAY_MS = 1000 * 60 * 60 * 24;
const HOUR_MS = 1000 * 60 * 60;

const ORBIT_COUNT = 4;

function envNumber(env: Record<string, string | undefined>, name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) throw new Error(`invalid numeric env var: ${name}="${raw}"`);
  return parsed;
}

/** Runs the shared API-server check once and logs ONE actionable ERROR line when the API cannot be used
 *  (ADR 0012 D3). The line starts `Kubernetes API server <state>:` and carries only the fixed hint, never a
 *  raw error. A failing check is advisory and never throws. */
export async function reportApiServerAtStartup(check: () => Promise<ApiServerStatus>): Promise<void> {
  try {
    const status = await check();
    if (status.state === 'ok' || status.state === 'not-in-cluster' || status.state === 'pending') return;
    console.error(`[orchestrator] ERROR: Kubernetes API server ${status.state}: ${status.hint ?? ''}`);
  } catch {
    // advisory only
  }
}

export interface ScopeRunFieldsDeps {
  createLister(selector?: string): () => Promise<LiveNamespace[]>;
  createRotation(statePath: string): NonNullable<RunConfig['scope']>['rotation'];
}

/** The scope-dependent RunConfig fields (ADR 0011): which namespaces to visit and the per-run cap.
 *  Legacy env (ORBITAL_WATCH_NAMESPACE only) yields no `scope` and today's cap, so the single-namespace
 *  path is untouched. A multi-namespace scope clamps the per-run cap to its share of the daily cap. */
export function buildScopeRunFields(
  env: Record<string, string | undefined>,
  deps: ScopeRunFieldsDeps,
): { namespace: string; scope?: NonNullable<RunConfig['scope']>; maxUsdPerRun: number | undefined; description: string } {
  const watch = parseWatchScopeEnv(env);
  const configuredRunCap = envNumber(env, 'ORBITAL_MAX_USD_PER_RUN');
  const description = formatScope(watch);
  if (!isMultiNamespace(watch)) {
    return { namespace: watch.namespaces[0]!, maxUsdPerRun: configuredRunCap, description };
  }
  const lister = deps.createLister(watch.mode === 'selector' ? watch.selector : undefined);
  const rotation = deps.createRotation(env.ORBITAL_SCOPE_ROTATION_STATE_PATH || '/data/scope-rotation.json');
  const scope: NonNullable<RunConfig['scope']> = {
    mode: watch.mode as 'all' | 'list' | 'selector',
    resolve: async () => resolveNamespaces(watch, watch.mode === 'list' ? undefined : await lister()),
    rotation,
    maxNamespacesPerRun: envNumber(env, 'ORBITAL_MAX_NAMESPACES_PER_RUN') ?? 10,
    // Wall-clock budget per orbit run: 80% of the schedule interval (at least 60 s) unless set; 0 = unlimited.
    maxRunMs: (envNumber(env, 'ORBITAL_MAX_RUN_SECONDS') ?? Math.max(60, 0.8 * ((envNumber(env, 'ORBITAL_SCHEDULE_INTERVAL_MS') ?? 60_000) / 1000))) * 1000,
  };
  const maxUsdPerRun = effectiveMaxUsdPerRun({
    maxUsdPerRun: configuredRunCap,
    maxUsdPerDay: envNumber(env, 'ORBITAL_MAX_USD_PER_DAY'),
    dailyCapMinTicks: envNumber(env, 'ORBITAL_DAILY_CAP_MIN_TICKS') ?? 4,
    orbitCount: ORBIT_COUNT,
    multi: true,
  });
  // `namespace` is unused when `scope` is set (the run visits resolved namespaces); a placeholder keeps the type.
  return { namespace: '*', scope, maxUsdPerRun, description };
}

function buildWorkloadsRegistry() {
  const { core, apps, rbac } = createKubeClients();
  const policy = loadPolicyArtifact(process.env.ORBITAL_POLICY_PATH);
  return createWorkloadsTrustedRegistry(
    [
      createListPodsTool(core), createListDeploymentsTool(apps), createListEventsTool(core),
      createReadPodLogsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
    ],
    policy,
  );
}

/** Phase 3 (network orbit): mirrors buildWorkloadsRegistry() above for the network orbit's own
 *  kube clients/tools/policy. `ORBITAL_NETWORK_POLICY_PATH` falls back to
 *  @orbital/orbit-network's NETWORK_POLICY when unset, mirroring ORBITAL_POLICY_PATH's existing
 *  fallback-to-WORKLOADS_POLICY behavior exactly (see loadNetworkPolicyArtifact()). */
function buildNetworkRegistry() {
  const { networking, core } = createNetworkKubeClients();
  const policy = loadNetworkPolicyArtifact(process.env.ORBITAL_NETWORK_POLICY_PATH);
  return createNetworkTrustedRegistry(
    [createListNetworkPoliciesTool(networking), createListServicesTool(core)],
    policy,
  );
}

/** Phase 3 (identity orbit): mirrors buildNetworkRegistry() above for the identity orbit's own
 *  kube clients/tools/policy. `ORBITAL_IDENTITY_POLICY_PATH` falls back to
 *  @orbital/orbit-identity's IDENTITY_POLICY when unset, mirroring ORBITAL_NETWORK_POLICY_PATH's
 *  existing fallback-to-NETWORK_POLICY behavior exactly (see loadIdentityPolicyArtifact()). */
function buildIdentityRegistry() {
  const { core, rbac } = createIdentityKubeClients();
  const policy = loadIdentityPolicyArtifact(process.env.ORBITAL_IDENTITY_POLICY_PATH);
  return createIdentityTrustedRegistry(
    [
      createIdentityListPodsTool(core), createIdentityListRoleBindingsTool(rbac),
      createIdentityListClusterRoleBindingsTool(rbac), createListRolesTool(rbac), createListClusterRolesTool(rbac),
    ],
    policy,
  );
}

/** Phase 3 (posture orbit): mirrors buildIdentityRegistry() above for the posture orbit's own
 *  kube clients/tools/policy. `ORBITAL_POSTURE_POLICY_PATH` falls back to
 *  @orbital/orbit-posture's POSTURE_POLICY when unset, mirroring ORBITAL_IDENTITY_POLICY_PATH's
 *  existing fallback-to-IDENTITY_POLICY behavior exactly (see loadPosturePolicyArtifact()). */
function buildPostureRegistry() {
  const { core, rbac, networking } = createPostureKubeClients();
  const policy = loadPosturePolicyArtifact(process.env.ORBITAL_POSTURE_POLICY_PATH);
  return createPostureTrustedRegistry(
    [
      createPostureListPodsTool(core), createPostureListRoleBindingsTool(rbac),
      createPostureListRolesTool(rbac), createPostureListClusterRolesTool(rbac),
      createPostureListNetworkPoliciesTool(networking),
    ],
    policy,
  );
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendInternalListenerJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const SCAN_REFUSAL_STATUS = { busy: 409, cooldown: 429, 'daily-cap': 429, 'unknown-orbit': 400 } as const;

/** GET /internal/scan -> status; POST /internal/scan {orbits?: string[]} -> start a scan. Called by
 *  the server container over localhost (same pod). Validates the body shape here; the scan
 *  service owns every policy decision (busy, cooldown, daily cap, unknown orbit). */
async function handleScanRoute(
  scan: Pick<ScanService, 'status' | 'request'>,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method === 'GET') {
    sendInternalListenerJson(res, 200, scan.status());
    return;
  }
  if (req.method !== 'POST') {
    sendInternalListenerJson(res, 405, { error: 'method_not_allowed' });
    return;
  }
  let orbits: string[] | undefined;
  try {
    const body = (await readJsonBody(req)) as { orbits?: unknown };
    if (body.orbits !== undefined) {
      const ok = Array.isArray(body.orbits) && body.orbits.length <= 8 && body.orbits.every((o) => typeof o === 'string' && o.length <= 32);
      if (!ok) {
        sendInternalListenerJson(res, 400, { error: 'invalid_orbits' });
        return;
      }
      orbits = body.orbits as string[];
    }
  } catch {
    sendInternalListenerJson(res, 400, { error: 'bad_request' });
    return;
  }
  const result = scan.request(orbits);
  if (result.accepted) sendInternalListenerJson(res, 202, result);
  else sendInternalListenerJson(res, SCAN_REFUSAL_STATUS[result.reason], result);
}

/**
 * `remediation-executor` runs as a second Pod and cannot share this orchestrator Pod's local
 * `emptyDir` evidence log, so it calls back into this narrow, NetworkPolicy-scoped internal
 * endpoint to append every approval-lifecycle event to the SAME hash-chained log via the SAME
 * `store.append()` the scheduler loop already uses. Validates `body.tool` starts with
 * `remediation.` (defense-in-depth even though the only real caller is a narrowly-RBAC'd,
 * NetworkPolicy-restricted pod) -- rejects anything else with 400 before ever calling append().
 * Extracted as its own exported function so this validation has a direct unit test (main()'s own
 * body stays untestable in isolation, per this file's existing header caveat).
 */
export function createInternalAuditListener(
  store: AuditAppender,
  scan?: Pick<ScanService, 'status' | 'request'>,
  opts: { acceptAuditEvents?: boolean } = {},
): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (scan && req.url === '/internal/scan') {
      await handleScanRoute(scan, req, res);
      return;
    }
    // With remediation disabled (chart remediation.enabled=false) nothing legitimate posts here.
    if (opts.acceptAuditEvents === false || req.method !== 'POST' || req.url !== '/internal/audit-events') {
      sendInternalListenerJson(res, 404, { error: 'not_found' });
      return;
    }
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      if (typeof body.tool !== 'string' || !body.tool.startsWith('remediation.')) {
        sendInternalListenerJson(res, 400, { error: 'invalid_tool' });
        return;
      }
      const entry = await store.append(body as Parameters<AuditAppender['append']>[0]);
      sendInternalListenerJson(res, 200, entry);
    } catch (err) {
      console.error('[orchestrator] internal audit-append listener error:', err);
      sendInternalListenerJson(res, 400, { error: 'bad_request' });
    }
  });
}

async function main(): Promise<void> {
  const modelConfig = readModelConfig(process.env);
  registerModelPricing(modelConfig.byo.pricing ? { model: modelConfig.byo.model, ...modelConfig.byo.pricing } : undefined);
  const { triageClient, verdictClient, notes } = buildModelClients(modelConfig);
  console.log(`[orchestrator] ${describeModelConfig(modelConfig)}`);
  for (const n of notes) console.warn(`[orchestrator] ${n}`);
  if (modelConfig.byo.keyState !== 'set' && modelConfig.byo.provider !== 'openai-compatible') {
    console.error(
      '[orchestrator] ERROR: models.byo has no API key (set models.byo.existingSecret or models.byo.apiKey); ' +
      'investigations will record "no model API key is configured" until it is set',
    );
  }

  const store = new JsonlAuditStore(process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl');
  const internalAuditPort = optionalNumericEnv('ORBITAL_INTERNAL_AUDIT_PORT', 9091);
  // The scan service needs the per-orbit run configs, which are built further down; the listener
  // starts first, so it talks to the service through this holder until it exists.
  const scanHolder: { service?: ScanService } = {};
  const internalAuditListener = createInternalAuditListener(store, {
    status: () => scanHolder.service?.status() ?? { running: false, orbits: [], startedAt: null, finishedAt: null },
    request: (orbits) =>
      scanHolder.service?.request(orbits) ??
      { accepted: false as const, reason: 'busy' as const, message: 'Orbital is still starting up.' },
  }, { acceptAuditEvents: process.env.ORBITAL_REMEDIATION_ENABLED === 'true' });
  internalAuditListener.listen(internalAuditPort, () => {
    console.log(`[orchestrator] internal audit-append listener on port ${internalAuditPort}`);
  });

  const slackWebhookUrl = process.env.ORBITAL_SLACK_WEBHOOK_URL;
  const webhookUrl = process.env.ORBITAL_WEBHOOK_URL;

  // REM-FIX MEDIUM (post-close holistic recheck, finding 4): construct the Prometheus HTTP
  // listener ONCE for this process's entire lifetime and pass the SAME RunObserver into every
  // triggerRun() call below (the initial one-off run AND every scheduled tick) -- see
  // RunConfig.runObserver's doc comment (run.ts) for why binding a fresh listener per call is
  // a live leak/silent-failure risk once the scheduler runs continuously.
  const runObserver = createRunObserver({ port: optionalNumericEnv('ORBITAL_PROMETHEUS_PORT', 9090) });
  await runObserver.prometheus.ready.catch((err) =>
    console.error('[orchestrator] Prometheus /metrics listener failed to bind, exporter is degraded:', err),
  );

  // Cost guards. Like the Prometheus observer these are built ONCE for the process and shared by
  // every orbit and every tick: the input gate only works if it remembers the previous tick, and
  // the daily budget only means anything if all four orbits draw on the same one.
  const gateMaxAgeHours = optionalNumericEnv('ORBITAL_INPUT_GATE_MAX_AGE_HOURS', 6);
  const inputGate = new InputGate({
    maxAgeMs: gateMaxAgeHours * HOUR_MS,
    statePath: process.env.ORBITAL_INPUT_GATE_STATE_PATH ?? '/data/input-gate.json',
  });
  const maxUsdPerDay = optionalNumericEnv('ORBITAL_MAX_USD_PER_DAY');
  const dailyBudget = new DailyBudget({ maxUsd: maxUsdPerDay });
  console.log(
    `[orchestrator] cost guards: skip unchanged input for up to ${gateMaxAgeHours || 'no'}h (0 = gate off), ` +
    `daily cap ${maxUsdPerDay ? `$${maxUsdPerDay}` : 'none'}`,
  );

  const scopeFields = buildScopeRunFields(process.env, {
    createLister: (selector) => createNamespaceLister(createKubeClients().core, selector),
    createRotation: (statePath) => new RotationStore({ statePath }),
  });
  const sharedRunConfigFields = {
    namespace: scopeFields.namespace, scope: scopeFields.scope,
    triageClient, verdictClient, store, runObserver, inputGate, dailyBudget,
    // One fixed-vocabulary status record per orbit run, and a read-only GET /version reachability check.
    recordTickSummary: true, kubeProbe: createKubeProbe(),
    heartbeat: () => touchHeartbeat(process.env.ORBITAL_HEARTBEAT_PATH ?? DEFAULT_HEARTBEAT_PATH),
    maxUsdPerRun: scopeFields.maxUsdPerRun,
    slack: slackWebhookUrl ? { webhookUrl: slackWebhookUrl, uiBaseUrl: process.env.ORBITAL_UI_BASE_URL } : undefined,
    webhook: webhookUrl ? { url: webhookUrl } : undefined,
  };
  const workloadsRunConfig: RunConfig = { ...sharedRunConfigFields, registry: buildWorkloadsRegistry() };
  const networkRunConfig: RunConfig = {
    ...sharedRunConfigFields,
    registry: buildNetworkRegistry(),
    orbit: { ...NETWORK_ORBIT, runInvestigation: runNetworkInvestigation },
  };
  const identityRunConfig: RunConfig = {
    ...sharedRunConfigFields,
    registry: buildIdentityRegistry(),
    orbit: { ...IDENTITY_ORBIT, runInvestigation: runIdentityInvestigation },
  };
  const postureRunConfig: RunConfig = {
    ...sharedRunConfigFields,
    registry: buildPostureRegistry(),
    orbit: { ...POSTURE_ORBIT, runInvestigation: runPostureInvestigation },
  };

  scanHolder.service = new ScanService({
    targets: [
      { orbit: 'workloads', config: workloadsRunConfig },
      { orbit: 'network', config: networkRunConfig },
      { orbit: 'identity', config: identityRunConfig },
      { orbit: 'posture', config: postureRunConfig },
    ],
    inputGate,
    dailyBudget,
    dailyCapUsd: maxUsdPerDay,
    cooldownMs: optionalNumericEnv('ORBITAL_SCAN_COOLDOWN_MS', 60_000),
  });

  const intervalMs = optionalNumericEnv('ORBITAL_SCHEDULE_INTERVAL_MS', 60_000);
  const retentionMaxAgeDays = optionalNumericEnv('ORBITAL_RETENTION_MAX_AGE_DAYS', 0);
  const retention = {
    auditLogPath: process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
    maxAgeMs: retentionMaxAgeDays * DAY_MS,
    // Retention granularity is days; there is no need to re-sweep the live evidence log + every
    // archived segment on every scheduler tick (default 60s) once retention is actually enabled.
    // Defaults to 1 hour, matching P5.4 REM-FIX MEDIUM's suggested ceiling; only meaningful when
    // maxAgeMs > 0 (runRetentionSweep() no-ops entirely when retention is disabled).
    minSweepIntervalMs: optionalNumericEnv('ORBITAL_RETENTION_MIN_SWEEP_INTERVAL_MS', HOUR_MS),
  };
  // REM-FIX HIGH (network-orbit REM-FIX finding 2): maxUsdPerRun is enforced by a brand-new
  // BudgetGate constructed independently inside every triggerRun() call (see run.ts) -- each
  // orbit enforces the SAME configured cap on its own, so real worst-case combined spend per
  // interval window is up to 4x a single orbit's cap now that 4 orbits are active. This does not
  // silently change the cap's semantics (each orbit's own per-run cap is unchanged); it only makes
  // the real, combined exposure visible to whoever configures ORBITAL_MAX_USD_PER_RUN.
  if (sharedRunConfigFields.maxUsdPerRun !== undefined) {
    console.log(
      `[orchestrator] cost cap: ${sharedRunConfigFields.maxUsdPerRun} USD per orbit per run` +
      `${scopeFields.scope ? ' (effective: min of ORBITAL_MAX_USD_PER_RUN and the per-tick share of the daily cap)' : ''}, ` +
      `${4 * sharedRunConfigFields.maxUsdPerRun} USD worst-case combined across 4 active orbits`,
    );
  }
  void reportApiServerAtStartup(createApiServerCheck());
  console.log(`[orchestrator] starting scheduler: scope=${scopeFields.description} intervalMs=${intervalMs} retentionMaxAgeDays=${retentionMaxAgeDays || 'disabled'}`);
  // Four independent orbits, fanned out as four independent runInitialAndSchedule() loops in
  // this one process/pod (Durable Decision: OPEN-1 Option C -- same pod/process, same
  // ServiceAccount, extended Role; no new Deployment). All loops share the same
  // heartbeatPath/retention: safe,
  // since touchHeartbeat() only updates the file's mtime and the liveness/readiness probes only
  // check "was it touched recently", not "by which loop" (see runInitialAndSchedule()'s own doc
  // comment below). They also share ONE sweepState object (REM-FIX HIGH finding 1) so their
  // retention sweeps throttle together against the one shared evidence log, instead of each loop
  // independently halving the real sweep interval.
  //
  // REM-FIX HIGH (network-orbit REM-FIX finding 3): genuinely concurrent, not sequential --
  // confirmed safe by direct inspection: BudgetGate is constructed fresh inside every
  // triggerRun() call (run.ts), so it carries no cross-call state; JsonlAuditStore (the shared
  // `store`) internally chains every append() onto a private per-instance mutex, serializing
  // writes regardless of caller order. No orbit's initial run needs to wait for another's to
  // settle before starting its own scheduler loop, and running them via startOrbits()'s
  // Promise.allSettled() means an operator sees all four orbits' progress logs interleaved
  // instead of one long silent gap while the first (potentially slow, on a large cluster)
  // orbit's initial run is still in flight.
  const sharedSweepState = { lastSweepAt: 0 };
  // LiteLLM runs with a tight memory limit and four orbits' first runs at once is its peak load
  // (it was OOM-killed within seconds of each start). Their scheduler loops start after their own
  // first run, so this offset also spreads the later ticks.
  const staggerMs = optionalNumericEnv('ORBITAL_ORBIT_STAGGER_MS', 30_000);
  console.log('[orchestrator] starting workloads orbit initial run + scheduler loop');
  console.log('[orchestrator] starting network orbit initial run + scheduler loop');
  console.log('[orchestrator] starting identity orbit initial run + scheduler loop');
  console.log('[orchestrator] starting posture orbit initial run + scheduler loop');
  const { workloadsHandle, networkHandle, identityHandle, postureHandle } = await startOrbits(
    runInitialAndSchedule(intervalMs, workloadsRunConfig, undefined, retention, sharedSweepState, 0 * staggerMs),
    runInitialAndSchedule(intervalMs, networkRunConfig, undefined, retention, sharedSweepState, 1 * staggerMs),
    runInitialAndSchedule(intervalMs, identityRunConfig, undefined, retention, sharedSweepState, 2 * staggerMs),
    runInitialAndSchedule(intervalMs, postureRunConfig, undefined, retention, sharedSweepState, 3 * staggerMs),
  );
  exitIfAllOrbitsFailed(workloadsHandle, networkHandle, identityHandle, postureHandle);

  const shutdown = (signal: string): void => {
    console.log(`[orchestrator] received ${signal}, stopping scheduler`);
    stopSchedulers(workloadsHandle, networkHandle, identityHandle, postureHandle);
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

/**
 * Touches the heartbeat once, BEFORE awaiting the initial (possibly slow) triggerRun() call,
 * then starts the interval scheduler once that initial run settles. Extracted as its own
 * exported function so this exact ordering has a direct unit test -- main()'s own top-level
 * side effects (real kube/model clients, required env vars) make it untestable in isolation.
 *
 * REM-FIX CRITICAL (regression introduced by 44fcdb5's readinessProbe fix): startScheduler()
 * already touches the heartbeat once on its own start (see scheduler.ts), but main() previously
 * called startScheduler() only AFTER this function's `await triggerRun(runConfig)` line
 * resolved -- so the heartbeat file did not exist yet for the ENTIRE duration of that initial,
 * unscheduled run. `orchestrator` and `server` run as two containers in ONE Pod, and Kubernetes
 * ANDs container readiness to compute Pod readiness: a missing heartbeat file failed the
 * orchestrator container's readinessProbe, which took the whole Pod (server/UI/API included)
 * out of the Service's endpoints for as long as that first run took -- realistic on a large
 * cluster with many pods to scan, well past the probe's initialDelaySeconds+failureThreshold*
 * periodSeconds window. Touching the heartbeat here, before the await, gives the probe a fresh
 * file to check while the first run is still in flight.
 *
 * This does NOT reintroduce the original P4.5 race (the reason startScheduler() is called
 * after, not before, the initial triggerRun() -- to avoid double-running an investigation
 * against a too-short interval): startScheduler()'s own interval timer is still only started
 * after this function's `await triggerRun(...)` settles, unchanged from before. Touching a
 * heartbeat file has no interaction with when triggerRun() itself gets invoked.
 */
export async function runInitialAndSchedule(
  intervalMs: number,
  runConfig: RunConfig,
  heartbeatPath: string = process.env.ORBITAL_HEARTBEAT_PATH ?? DEFAULT_HEARTBEAT_PATH,
  retention?: Parameters<typeof startScheduler>[3],
  // REM-FIX HIGH (network-orbit REM-FIX finding 1): optional, externally-owned retention-sweep
  // throttle state, forwarded straight through to startScheduler(). Additive -- omitted by every
  // existing single-orbit call site, which keeps getting a fresh per-call sweepState from
  // startScheduler()'s own default. main() below passes ONE shared sweepState into all of its
  // runInitialAndSchedule() calls so all four orbit loops throttle their retention sweep together
  // against the one shared evidence log, instead of each independently halving the real sweep
  // interval.
  sweepState?: Parameters<typeof startScheduler>[4],
  // Wait before the first run so the orbits do not all send their model calls at once. The
  // heartbeat is touched first, so the probes stay healthy while this waits.
  startDelayMs = 0,
): Promise<SchedulerHandle> {
  touchHeartbeat(heartbeatPath);
  if (startDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, startDelayMs));
  await triggerRun(runConfig).catch((err) => console.error('[orchestrator] initial run failed:', err));
  return startScheduler(intervalMs, runConfig, heartbeatPath, retention, sweepState);
}

/**
 * REM-FIX MEDIUM (re-hunt after REM-FIX #1, commit 51d55cf): runs all orbit-startup
 * runInitialAndSchedule() calls with fail isolation (extended from 2 to 3 orbits by Phase 3's
 * identity orbit wiring, and from 3 to 4 orbits by Phase 3's posture orbit wiring). A plain
 * `Promise.all()` (what REM-FIX #1 introduced) has no fail-isolation between the calls -- if any
 * genuinely rejects, `Promise.all()`'s fail-fast behavior propagates straight to main()'s own
 * `.catch(() => process.exit(1))`, killing the ENTIRE process, including any OTHER orbit's
 * scheduler loop that may have already started successfully and is running fine.
 * `Promise.allSettled()` waits for all to settle and never rejects itself; each settlement is
 * inspected individually so one orbit's failure is logged (naming which orbit failed) without
 * ever preventing another orbit's already-resolved handle from being returned and used.
 *
 * Currently unreachable in practice (touchHeartbeat() never throws, triggerRun() has an inline
 * .catch()), but this keeps the invariant enforced and unit-tested for when that changes.
 * Extracted as its own exported function so this fail-isolation property has a direct unit test
 * (main()'s own body stays untestable in isolation, per this file's existing header caveat).
 */
export async function startOrbits(
  workloadsPromise: Promise<SchedulerHandle>,
  networkPromise: Promise<SchedulerHandle>,
  identityPromise: Promise<SchedulerHandle>,
  posturePromise: Promise<SchedulerHandle>,
): Promise<{
  workloadsHandle: SchedulerHandle | undefined;
  networkHandle: SchedulerHandle | undefined;
  identityHandle: SchedulerHandle | undefined;
  postureHandle: SchedulerHandle | undefined;
}> {
  const [workloadsResult, networkResult, identityResult, postureResult] = await Promise.allSettled([
    workloadsPromise, networkPromise, identityPromise, posturePromise,
  ]);

  if (workloadsResult.status === 'rejected') {
    console.error('[orchestrator] workloads orbit failed to start:', workloadsResult.reason);
  }
  if (networkResult.status === 'rejected') {
    console.error('[orchestrator] network orbit failed to start:', networkResult.reason);
  }
  if (identityResult.status === 'rejected') {
    console.error('[orchestrator] identity orbit failed to start:', identityResult.reason);
  }
  if (postureResult.status === 'rejected') {
    console.error('[orchestrator] posture orbit failed to start:', postureResult.reason);
  }

  return {
    workloadsHandle: workloadsResult.status === 'fulfilled' ? workloadsResult.value : undefined,
    networkHandle: networkResult.status === 'fulfilled' ? networkResult.value : undefined,
    identityHandle: identityResult.status === 'fulfilled' ? identityResult.value : undefined,
    postureHandle: postureResult.status === 'fulfilled' ? postureResult.value : undefined,
  };
}

/**
 * REM-FIX CRITICAL (3rd re-hunt, correlated all-orbits-fail blind spot; extended from 2 to 3
 * orbits by Phase 3's identity orbit wiring, and from 3 to 4 orbits by Phase 3's posture orbit
 * wiring): startOrbits() isolates failure between the orbit loops -- a single rejecting call
 * never tears down another, already-started orbit's handle (see startOrbits()'s own doc
 * comment). But all of main()'s runInitialAndSchedule() calls share the SAME default
 * heartbeatPath (each passes `heartbeatPath: undefined`, falling through to the same
 * ORBITAL_HEARTBEAT_PATH/DEFAULT_HEARTBEAT_PATH), so a single underlying cause -- e.g. a
 * filesystem failure on that shared path -- is a plausible correlated cause that can make ALL
 * runInitialAndSchedule() promises reject simultaneously, not just one. If that happens,
 * startOrbits() returns { workloadsHandle: undefined, networkHandle: undefined, identityHandle:
 * undefined, postureHandle: undefined }: without this check, main() would log error lines for
 * each and then proceed past that point to register signal handlers and return normally -- the
 * process stays alive indefinitely (the Prometheus /metrics listener keeps the event loop alive)
 * doing ZERO orbit work, with no immediate crash to trigger a faster pod restart. Detection would
 * then depend entirely on the heartbeat going stale and the Kubernetes liveness probe eventually
 * restarting the pod -- real, but much slower than a direct signal.
 *
 * This intentionally does NOT change the "some succeed, some fail" case -- a partial start (any
 * handle defined) keeps running exactly as startOrbits() already handles it; this check fires
 * only when ALL FOUR handles are undefined (a 3-of-4 failure must NOT exit). Extracted as its
 * own exported function so this all-or-nothing exit condition has a direct unit test (main()'s
 * own body stays untestable in isolation, per this file's existing header caveat).
 */
export function exitIfAllOrbitsFailed(
  workloadsHandle: SchedulerHandle | undefined,
  networkHandle: SchedulerHandle | undefined,
  identityHandle: SchedulerHandle | undefined,
  postureHandle: SchedulerHandle | undefined,
): void {
  if (
    workloadsHandle === undefined && networkHandle === undefined &&
    identityHandle === undefined && postureHandle === undefined
  ) {
    console.error(
      '[orchestrator] FATAL: all workloads, network, identity, and posture orbits failed to start -- no scheduler is running, exiting',
    );
    process.exit(1);
  }
}

/**
 * REM-FIX MEDIUM (network-orbit REM-FIX finding 4): stops all orbit schedulers with isolation
 * (extended from 2 to 3 orbits by Phase 3's identity orbit wiring, and from 3 to 4 orbits by
 * Phase 3's posture orbit wiring) -- a throw from any handle's stop() must not prevent the
 * others' stop() from being called. stop() is just clearInterval() today and cannot throw, but
 * this stays latent-safe if stop() is ever extended. Extracted as its own exported function so
 * this isolation property has a direct unit test (main()'s own body stays untestable in
 * isolation, per this file's existing caveat).
 *
 * Any handle may be `undefined` if startOrbits() above already logged that orbit's startup
 * failure and never produced a handle to stop.
 */
export function stopSchedulers(
  workloadsHandle: SchedulerHandle | undefined,
  networkHandle: SchedulerHandle | undefined,
  identityHandle: SchedulerHandle | undefined,
  postureHandle: SchedulerHandle | undefined,
): void {
  try {
    workloadsHandle?.stop();
  } catch (err) {
    console.error('[orchestrator] workloads scheduler stop() failed:', err);
  } finally {
    try {
      networkHandle?.stop();
    } catch (err) {
      console.error('[orchestrator] network scheduler stop() failed:', err);
    } finally {
      try {
        identityHandle?.stop();
      } catch (err) {
        console.error('[orchestrator] identity scheduler stop() failed:', err);
      } finally {
        try {
          postureHandle?.stop();
        } catch (err) {
          console.error('[orchestrator] posture scheduler stop() failed:', err);
        }
      }
    }
  }
}

// ESM equivalent of the CommonJS `require.main === module` guard: only auto-run main() when
// this file is the process's actual entrypoint (`node dist/main.js`), not when it's imported
// (e.g. by main.spec.ts) -- importing it must never trigger a real startup attempt/process.exit.
const isMainModule = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  main().catch((err) => {
    console.error('[orchestrator] fatal startup error:', err);
    process.exit(1);
  });
}
