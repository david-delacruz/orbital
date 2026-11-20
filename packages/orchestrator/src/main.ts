import { fileURLToPath } from 'node:url';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import {
  ClusterIdSchema, FeedbackInputSchema, auditHmacKeyFromEnv, DailyBudget, InputGate, RepeatIndex, SubjectDeliveryGate, JsonlAuditStore, createRunObserver, effectiveMaxUsdPerRun, formatScope, isMultiNamespace,
  parseWatchScopeEnv, resolveNamespaces, type AuditAppender, type ClusterHealth, type LiveNamespace,
} from '@orbital/core';
import { createKubeClients } from '@orbital/orbit-workloads';
import { runNetworkInvestigation } from '@orbital/orbit-network';
import { runIdentityInvestigation } from '@orbital/orbit-identity';
import { runPostureInvestigation } from '@orbital/orbit-posture';
// Imported directly from their source modules (not via './index.js') so unit tests can
// vi.spyOn(runModule, 'triggerRun') / vi.spyOn(schedulerModule, 'startScheduler') and have the
// spy actually observed by the code below -- re-export bindings through a barrel file are not
// reliably interceptable the same way (see scheduler.spec.ts for the same direct-import pattern).
import { triggerRun, type RunConfig } from './run.js';
import { ScanService } from './scan.js';
import { startScheduler, type SchedulerHandle } from './scheduler.js';
import { optionalNumericEnv } from './load-config.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';
import { NETWORK_ORBIT, IDENTITY_ORBIT, POSTURE_ORBIT } from './orbit-registry.js';
import { readModelConfig, describeModelConfig, describeAgentModels } from './model-config.js';
import { buildAgentModelClients } from './model-clients.js';
import { registerModelPricing } from './model-pricing.js';
import { createNamespaceLister } from './scope/namespace-lister.js';
import { RotationStore } from './scope/rotation-store.js';
import { FeedbackStore } from './feedback/feedback-store.js';
import { createApiServerCheck, createKubeProbe } from './kube-probe.js';
import { envNumber } from './env-number.js';
import { buildIdentityRegistry, buildNetworkRegistry, buildPostureRegistry, buildWorkloadsRegistry } from './orbit-registries.js';
import { loadRemoteClusters } from './clusters/load-clusters.js';
import { assembleRemoteCluster, type RemoteLoopEntry } from './clusters/remote-loops.js';
import type { ClusterGate } from './clusters/cluster-gate.js';
import type { ApiServerStatus } from '@orbital/core';

const DAY_MS = 1000 * 60 * 60 * 24;
const HOUR_MS = 1000 * 60 * 60;

const ORBIT_COUNT = 4;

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

/** GET /internal/feedback -> { latest, all }; POST /internal/feedback {verdictId, rating, note?} -> the stored entry
 *  (ADR 0019). Called by the server container over localhost (same pod); the server has already checked that the
 *  verdict exists and that the caller is authenticated. The body is validated again here. */
async function handleFeedbackRoute(store: Pick<FeedbackStore, 'append' | 'readAll' | 'latest'>, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'GET') {
    sendInternalListenerJson(res, 200, { latest: store.latest(), all: store.readAll() });
    return;
  }
  if (req.method !== 'POST') {
    sendInternalListenerJson(res, 405, { error: 'method_not_allowed' });
    return;
  }
  let input;
  try {
    const parsed = FeedbackInputSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      sendInternalListenerJson(res, 400, { error: 'invalid_feedback' });
      return;
    }
    input = parsed.data;
  } catch {
    sendInternalListenerJson(res, 400, { error: 'bad_request' });
    return;
  }
  try {
    sendInternalListenerJson(res, 200, store.append(input));
  } catch (err) {
    console.error('[orchestrator] feedback append failed:', err instanceof Error ? err.message : err);
    sendInternalListenerJson(res, 500, { error: 'feedback_not_saved' });
  }
}

const SCAN_REFUSAL_STATUS = { busy: 409, cooldown: 429, 'daily-cap': 429, 'unknown-orbit': 400, 'unknown-cluster': 400 } as const;

/** GET /internal/scan -> status; POST /internal/scan {orbits?: string[], cluster?: string} -> start a scan. Called by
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
  let cluster: string | undefined;
  try {
    const body = (await readJsonBody(req)) as { orbits?: unknown; cluster?: unknown };
    if (body.orbits !== undefined) {
      const ok = Array.isArray(body.orbits) && body.orbits.length <= 8 && body.orbits.every((o) => typeof o === 'string' && o.length <= 32);
      if (!ok) {
        sendInternalListenerJson(res, 400, { error: 'invalid_orbits' });
        return;
      }
      orbits = body.orbits as string[];
    }
    if (body.cluster !== undefined) {
      // A cluster id is operator-configured DNS-1123; anything else never reaches the scan service.
      const parsed = ClusterIdSchema.safeParse(body.cluster);
      if (!parsed.success) {
        sendInternalListenerJson(res, 400, { error: 'invalid_cluster' });
        return;
      }
      cluster = parsed.data;
    }
  } catch {
    sendInternalListenerJson(res, 400, { error: 'bad_request' });
    return;
  }
  const result = cluster === undefined ? scan.request(orbits) : scan.request(orbits, cluster);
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
  opts: { acceptAuditEvents?: boolean; clusters?: () => ClusterHealth[]; feedback?: Pick<FeedbackStore, 'append' | 'readAll' | 'latest'> } = {},
): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // GET /internal/clusters: the health of every REMOTE cluster (the server adds the local one). Only exists
    // when the caller supplies a source, so a single-cluster install answers 404 exactly as before.
    if (opts.clusters && req.url === '/internal/clusters') {
      if (req.method !== 'GET') {
        sendInternalListenerJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      sendInternalListenerJson(res, 200, opts.clusters());
      return;
    }
    if (opts.feedback && req.url === '/internal/feedback') {
      await handleFeedbackRoute(opts.feedback, req, res);
      return;
    }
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
  const { global: { triageClient, verdictClient }, agents: agentClients, notes } = buildAgentModelClients(modelConfig);
  console.log(`[orchestrator] ${describeModelConfig(modelConfig)}`);
  for (const line of describeAgentModels(modelConfig)) console.log(`[orchestrator] ${line}`);
  for (const n of notes) console.warn(`[orchestrator] ${n}`);
  if (modelConfig.byo.keyState !== 'set' && modelConfig.byo.provider !== 'openai-compatible') {
    console.error(
      '[orchestrator] ERROR: models.byo has no API key (set models.byo.existingSecret or models.byo.apiKey); ' +
      'investigations will record "no model API key is configured" until it is set',
    );
  }

  const store = new JsonlAuditStore(process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl', { hmacKey: auditHmacKeyFromEnv() });
  const internalAuditPort = optionalNumericEnv('ORBITAL_INTERNAL_AUDIT_PORT', 9091);
  // The scan service needs the per-orbit run configs, which are built further down; the listener
  // starts first, so it talks to the service through this holder until it exists.
  const scanHolder: { service?: ScanService } = {};
  // Filled once the remote clusters are assembled below; until then (and for a single-cluster install) it is empty.
  const clusterGates: ClusterGate[] = [];
  const internalAuditListener = createInternalAuditListener(store, {
    status: () => scanHolder.service?.status() ?? { running: false, orbits: [], startedAt: null, finishedAt: null },
    request: (orbits, cluster) =>
      scanHolder.service?.request(orbits, cluster) ??
      { accepted: false as const, reason: 'busy' as const, message: 'Orbital is still starting up.' },
  }, {
    acceptAuditEvents: process.env.ORBITAL_REMEDIATION_ENABLED === 'true',
    feedback: new FeedbackStore({ path: process.env.ORBITAL_FEEDBACK_PATH || '/data/feedback.jsonl' }),
    // Only a process that was given remote clusters exposes the route; a plain install answers 404 as before.
    ...(process.env.ORBITAL_CLUSTERS_PATH ? { clusters: () => clusterGates.map((g) => g.health()) } : {}),
  });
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
  const dailyBudget = new DailyBudget({
    maxUsd: maxUsdPerDay,
    statePath: process.env.ORBITAL_DAILY_SPEND_STATE_PATH ?? '/data/daily-spend.json',
  });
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
    // One gate for all four orbits, so a service account three orbits report is alerted once.
    subjectGate: new SubjectDeliveryGate(),
    repeatIndex: new RepeatIndex(),
    deliveredVerdictIds: new Set<string>(),
    // One fixed-vocabulary status record per orbit run, and a read-only GET /version reachability check.
    recordTickSummary: true, kubeProbe: createKubeProbe(),
    heartbeat: () => touchHeartbeat(process.env.ORBITAL_HEARTBEAT_PATH ?? DEFAULT_HEARTBEAT_PATH),
    maxUsdPerRun: scopeFields.maxUsdPerRun,
    slack: slackWebhookUrl ? { webhookUrl: slackWebhookUrl, uiBaseUrl: process.env.ORBITAL_UI_BASE_URL } : undefined,
    webhook: webhookUrl ? { url: webhookUrl } : undefined,
  };
  // Per-agent models (ADR 0017): each orbit runs on its own client pair; without overrides they are the global pair.
  const workloadsRunConfig: RunConfig = { ...sharedRunConfigFields, ...agentClients.workloads, registry: buildWorkloadsRegistry() };
  const networkRunConfig: RunConfig = {
    ...sharedRunConfigFields,
    ...agentClients.network,
    registry: buildNetworkRegistry(),
    orbit: { ...NETWORK_ORBIT, runInvestigation: runNetworkInvestigation },
  };
  const identityRunConfig: RunConfig = {
    ...sharedRunConfigFields,
    ...agentClients.identity,
    registry: buildIdentityRegistry(),
    orbit: { ...IDENTITY_ORBIT, runInvestigation: runIdentityInvestigation },
  };
  const postureRunConfig: RunConfig = {
    ...sharedRunConfigFields,
    ...agentClients.posture,
    registry: buildPostureRegistry(),
    orbit: { ...POSTURE_ORBIT, runInvestigation: runPostureInvestigation },
  };

  // Remote clusters (ADR 0013). Unset ORBITAL_CLUSTERS_PATH, an empty list or a bad file: none, local-only.
  const { clusters: remoteClusters, error: clustersError } = loadRemoteClusters(process.env);
  if (clustersError) console.error(`[orchestrator] ERROR remote clusters disabled: ${clustersError}`);
  const staggerMs = optionalNumericEnv('ORBITAL_ORBIT_STAGGER_MS', 30_000);
  const remoteEntries: RemoteLoopEntry[] = [];
  for (const cfg of remoteClusters) {
    const assembled = assembleRemoteCluster(cfg, {
      env: process.env, store, dailyBudget, staggerMs, shared: sharedRunConfigFields, agentClients,
      createRotation: (statePath) => new RotationStore({ statePath }),
    });
    clusterGates.push(assembled.gate);
    remoteEntries.push(...assembled.entries);
    console.log(
      `[orchestrator] remote cluster ${cfg.name}: ${cfg.namespaces.length} namespace(s), daily cap $${cfg.maxUsdPerDay}, ` +
      `first loops after ${cfg.scheduleOffsetMs} ms`,
    );
  }

  scanHolder.service = new ScanService({
    targets: [
      { orbit: 'workloads', config: workloadsRunConfig },
      { orbit: 'network', config: networkRunConfig },
      { orbit: 'identity', config: identityRunConfig },
      { orbit: 'posture', config: postureRunConfig },
      ...remoteEntries.map((e) => ({ orbit: e.orbit, cluster: e.cluster, config: e.config })),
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
      `${4 * sharedRunConfigFields.maxUsdPerRun} USD worst-case combined across 4 active orbits` +
      (remoteEntries.length > 0 ? ` (local cluster; ${remoteEntries.length} remote orbit loops are capped by their cluster's daily cap)` : ''),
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
  console.log('[orchestrator] starting workloads orbit initial run + scheduler loop');
  console.log('[orchestrator] starting network orbit initial run + scheduler loop');
  console.log('[orchestrator] starting identity orbit initial run + scheduler loop');
  console.log('[orchestrator] starting posture orbit initial run + scheduler loop');
  for (const e of remoteEntries) console.log(`[orchestrator] starting ${e.label} initial run + scheduler loop`);
  const handles = await startLoops([
    { label: 'workloads orbit', promise: runInitialAndSchedule(intervalMs, workloadsRunConfig, undefined, retention, sharedSweepState, 0 * staggerMs) },
    { label: 'network orbit', promise: runInitialAndSchedule(intervalMs, networkRunConfig, undefined, retention, sharedSweepState, 1 * staggerMs) },
    { label: 'identity orbit', promise: runInitialAndSchedule(intervalMs, identityRunConfig, undefined, retention, sharedSweepState, 2 * staggerMs) },
    { label: 'posture orbit', promise: runInitialAndSchedule(intervalMs, postureRunConfig, undefined, retention, sharedSweepState, 3 * staggerMs) },
    ...remoteEntries.map((e) => ({
      label: e.label,
      promise: runInitialAndSchedule(intervalMs, e.config, undefined, retention, sharedSweepState, e.delayMs),
    })),
  ]);
  exitIfAllLoopsFailed(handles);

  const shutdown = (signal: string): void => {
    console.log(`[orchestrator] received ${signal}, stopping scheduler`);
    stopLoops(handles, ['workloads', 'network', 'identity', 'posture', ...remoteEntries.map((e) => e.label)]);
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
export interface NamedLoop {
  label: string;
  promise: Promise<SchedulerHandle>;
}

/** startOrbits() for any number of loops (the four local ones plus four per remote cluster, ADR 0013): the
 *  same fail isolation, with the failing loop named. Returns the handles in the order given; never rejects. */
export async function startLoops(loops: NamedLoop[]): Promise<Array<SchedulerHandle | undefined>> {
  const settled = await Promise.allSettled(loops.map((l) => l.promise));
  return settled.map((result, i) => {
    if (result.status === 'rejected') {
      console.error(`[orchestrator] ${loops[i]!.label} failed to start:`, result.reason);
      return undefined;
    }
    return result.value;
  });
}

/** exitIfAllOrbitsFailed() for any number of loops: exits only when EVERY loop failed to start. */
export function exitIfAllLoopsFailed(handles: Array<SchedulerHandle | undefined>): void {
  if (handles.length > 0 && handles.every((h) => h === undefined)) {
    console.error(
      '[orchestrator] FATAL: all workloads, network, identity, and posture orbits failed to start -- no scheduler is running, exiting',
    );
    process.exit(1);
  }
}

/** stopSchedulers() for any number of loops: a throwing stop() never prevents the others. */
export function stopLoops(handles: Array<SchedulerHandle | undefined>, labels: string[] = []): void {
  handles.forEach((handle, i) => {
    try {
      handle?.stop();
    } catch (err) {
      console.error(`[orchestrator] ${labels[i] ?? `loop ${i}`} scheduler stop() failed:`, err);
    }
  });
}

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
  const [workloadsHandle, networkHandle, identityHandle, postureHandle] = await startLoops([
    { label: 'workloads orbit', promise: workloadsPromise },
    { label: 'network orbit', promise: networkPromise },
    { label: 'identity orbit', promise: identityPromise },
    { label: 'posture orbit', promise: posturePromise },
  ]);
  return { workloadsHandle, networkHandle, identityHandle, postureHandle };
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
  exitIfAllLoopsFailed([workloadsHandle, networkHandle, identityHandle, postureHandle]);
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
  stopLoops([workloadsHandle, networkHandle, identityHandle, postureHandle], ['workloads', 'network', 'identity', 'posture']);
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
