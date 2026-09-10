import { fileURLToPath } from 'node:url';
import { createOpenAI } from '@ai-craft/agent-llm';
import { JsonlAuditStore, createRunObserver } from '@orbital/core';
import {
  createKubeClients, createTriageClient, createWorkloadsTrustedRegistry,
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import {
  createKubeClients as createNetworkKubeClients, createNetworkTrustedRegistry,
  createListNetworkPoliciesTool, createListServicesTool, runNetworkInvestigation,
} from '@orbital/orbit-network';
// Imported directly from their source modules (not via './index.js') so unit tests can
// vi.spyOn(runModule, 'triggerRun') / vi.spyOn(schedulerModule, 'startScheduler') and have the
// spy actually observed by the code below -- re-export bindings through a barrel file are not
// reliably interceptable the same way (see scheduler.spec.ts for the same direct-import pattern).
import { triggerRun, type RunConfig } from './run.js';
import { startScheduler, type SchedulerHandle } from './scheduler.js';
import { loadPolicyArtifact, loadNetworkPolicyArtifact, optionalNumericEnv } from './load-config.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';
import { NETWORK_ORBIT } from './orbit-registry.js';

const DAY_MS = 1000 * 60 * 60 * 24;
const HOUR_MS = 1000 * 60 * 60;

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing required env var: ${name}`);
  return value;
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

async function main(): Promise<void> {
  const namespace = requiredEnv('ORBITAL_WATCH_NAMESPACE');
  const localBaseUrl = requiredEnv('ORBITAL_MODEL_LOCAL_BASE_URL');
  const byoBaseUrl = requiredEnv('ORBITAL_MODEL_BYO_BASE_URL');

  const triageClient = createTriageClient({
    local: createOpenAI({
      apiKey: process.env.ORBITAL_MODEL_LOCAL_API_KEY ?? '', baseUrl: localBaseUrl,
      model: process.env.ORBITAL_MODEL_LOCAL_MODEL ?? 'local-triage', tier: 'routine',
    }),
    emergencyFallback: createOpenAI({
      apiKey: process.env.ORBITAL_MODEL_BYO_API_KEY ?? '', baseUrl: byoBaseUrl,
      model: process.env.ORBITAL_MODEL_BYO_MODEL ?? 'byo-verdict', tier: 'routine',
    }),
    fallback: (process.env.ORBITAL_MODEL_FALLBACK as 'byo' | 'fail' | undefined) ?? 'fail',
  });
  const verdictClient = createOpenAI({
    apiKey: process.env.ORBITAL_MODEL_BYO_API_KEY ?? '', baseUrl: byoBaseUrl,
    model: process.env.ORBITAL_MODEL_BYO_MODEL ?? 'byo-verdict', tier: 'routine',
  });

  const store = new JsonlAuditStore(process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl');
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

  const sharedRunConfigFields = {
    namespace, triageClient, verdictClient, store, runObserver,
    maxUsdPerRun: optionalNumericEnv('ORBITAL_MAX_USD_PER_RUN'),
    slack: slackWebhookUrl ? { webhookUrl: slackWebhookUrl, uiBaseUrl: process.env.ORBITAL_UI_BASE_URL } : undefined,
    webhook: webhookUrl ? { url: webhookUrl } : undefined,
  };
  const workloadsRunConfig: RunConfig = { ...sharedRunConfigFields, registry: buildWorkloadsRegistry() };
  const networkRunConfig: RunConfig = {
    ...sharedRunConfigFields,
    registry: buildNetworkRegistry(),
    orbit: { ...NETWORK_ORBIT, runInvestigation: runNetworkInvestigation },
  };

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
  // interval window is up to 2x a single orbit's cap once a second orbit is active. This does not
  // silently change the cap's semantics (each orbit's own per-run cap is unchanged); it only makes
  // the real, combined exposure visible to whoever configures ORBITAL_MAX_USD_PER_RUN.
  if (sharedRunConfigFields.maxUsdPerRun !== undefined) {
    console.log(
      `[orchestrator] cost cap: ${sharedRunConfigFields.maxUsdPerRun} USD per orbit per run, ` +
      `${2 * sharedRunConfigFields.maxUsdPerRun} USD worst-case combined across 2 active orbits`,
    );
  }
  console.log(`[orchestrator] starting scheduler: namespace=${namespace} intervalMs=${intervalMs} retentionMaxAgeDays=${retentionMaxAgeDays || 'disabled'}`);
  // Two independent orbits, fanned out as two independent runInitialAndSchedule() loops in this
  // one process/pod (Durable Decision: OPEN-1 Option C -- same pod/process, same ServiceAccount,
  // extended Role; no new Deployment). Both loops share the same heartbeatPath/retention: safe,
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
  // writes regardless of caller order. Neither orbit's initial run needs to wait for the other's
  // to settle before starting its own scheduler loop, and running them via Promise.all() means an
  // operator sees both orbits' progress logs interleaved instead of one long silent gap while the
  // first (potentially slow, on a large cluster) orbit's initial run is still in flight.
  const sharedSweepState = { lastSweepAt: 0 };
  console.log('[orchestrator] starting workloads orbit initial run + scheduler loop');
  console.log('[orchestrator] starting network orbit initial run + scheduler loop');
  const { workloadsHandle, networkHandle } = await startOrbits(
    runInitialAndSchedule(intervalMs, workloadsRunConfig, undefined, retention, sharedSweepState),
    runInitialAndSchedule(intervalMs, networkRunConfig, undefined, retention, sharedSweepState),
  );
  exitIfBothOrbitsFailed(workloadsHandle, networkHandle);

  const shutdown = (signal: string): void => {
    console.log(`[orchestrator] received ${signal}, stopping scheduler`);
    stopSchedulers(workloadsHandle, networkHandle);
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
  // startScheduler()'s own default. main() below passes ONE shared sweepState into both of its
  // runInitialAndSchedule() calls so the two orbit loops throttle their retention sweep together
  // against the one shared evidence log, instead of each independently halving the real sweep
  // interval.
  sweepState?: Parameters<typeof startScheduler>[4],
): Promise<SchedulerHandle> {
  touchHeartbeat(heartbeatPath);
  await triggerRun(runConfig).catch((err) => console.error('[orchestrator] initial run failed:', err));
  return startScheduler(intervalMs, runConfig, heartbeatPath, retention, sweepState);
}

/**
 * REM-FIX MEDIUM (re-hunt after REM-FIX #1, commit 51d55cf): runs both orbit-startup
 * runInitialAndSchedule() calls with fail isolation. A plain `Promise.all()` (what REM-FIX #1
 * introduced) has no fail-isolation between the two calls -- if either genuinely rejects,
 * `Promise.all()`'s fail-fast behavior propagates straight to main()'s own
 * `.catch(() => process.exit(1))`, killing the ENTIRE process, including the OTHER orbit's
 * scheduler loop that may have already started successfully and is running fine.
 * `Promise.allSettled()` waits for both to settle and never rejects itself; each settlement is
 * inspected individually so one orbit's failure is logged (naming which orbit failed) without
 * ever preventing the other orbit's already-resolved handle from being returned and used.
 *
 * Currently unreachable in practice (touchHeartbeat() never throws, triggerRun() has an inline
 * .catch()), but this keeps the invariant enforced and unit-tested for when that changes.
 * Extracted as its own exported function so this fail-isolation property has a direct unit test
 * (main()'s own body stays untestable in isolation, per this file's existing header caveat).
 */
export async function startOrbits(
  workloadsPromise: Promise<SchedulerHandle>,
  networkPromise: Promise<SchedulerHandle>,
): Promise<{ workloadsHandle: SchedulerHandle | undefined; networkHandle: SchedulerHandle | undefined }> {
  const [workloadsResult, networkResult] = await Promise.allSettled([workloadsPromise, networkPromise]);

  if (workloadsResult.status === 'rejected') {
    console.error('[orchestrator] workloads orbit failed to start:', workloadsResult.reason);
  }
  if (networkResult.status === 'rejected') {
    console.error('[orchestrator] network orbit failed to start:', networkResult.reason);
  }

  return {
    workloadsHandle: workloadsResult.status === 'fulfilled' ? workloadsResult.value : undefined,
    networkHandle: networkResult.status === 'fulfilled' ? networkResult.value : undefined,
  };
}

/**
 * REM-FIX CRITICAL (3rd re-hunt, correlated both-orbits-fail blind spot): startOrbits() isolates
 * failure between the two orbit loops -- a single rejecting call never tears down the other,
 * already-started orbit's handle (see startOrbits()'s own doc comment). But both of main()'s
 * runInitialAndSchedule() calls share the SAME default heartbeatPath (both pass
 * `heartbeatPath: undefined`, falling through to the same ORBITAL_HEARTBEAT_PATH/
 * DEFAULT_HEARTBEAT_PATH), so a single underlying cause -- e.g. a filesystem failure on that
 * shared path -- is a plausible correlated cause that can make BOTH runInitialAndSchedule()
 * promises reject simultaneously, not just one. If that happens, startOrbits() returns
 * { workloadsHandle: undefined, networkHandle: undefined }: without this check, main() would log
 * two error lines and then proceed past that point to register signal handlers and return
 * normally -- the process stays alive indefinitely (the Prometheus /metrics listener keeps the
 * event loop alive) doing ZERO orbit work, with no immediate crash to trigger a faster pod
 * restart. Detection would then depend entirely on the heartbeat going stale and the Kubernetes
 * liveness probe eventually restarting the pod -- real, but much slower than a direct signal.
 *
 * This intentionally does NOT change the "one succeeds, one fails" case -- a partial start
 * (either handle defined) keeps running exactly as startOrbits() already handles it; this check
 * fires only when BOTH handles are undefined. Extracted as its own exported function so this
 * all-or-nothing exit condition has a direct unit test (main()'s own body stays untestable in
 * isolation, per this file's existing header caveat).
 */
export function exitIfBothOrbitsFailed(
  workloadsHandle: SchedulerHandle | undefined,
  networkHandle: SchedulerHandle | undefined,
): void {
  if (workloadsHandle === undefined && networkHandle === undefined) {
    console.error(
      '[orchestrator] FATAL: both workloads and network orbits failed to start -- no scheduler is running, exiting',
    );
    process.exit(1);
  }
}

/**
 * REM-FIX MEDIUM (network-orbit REM-FIX finding 4): stops both orbit schedulers with isolation --
 * a throw from workloadsHandle.stop() must not prevent networkHandle.stop() from being called.
 * stop() is just clearInterval() today and cannot throw, but this stays latent-safe if stop() is
 * ever extended. Extracted as its own exported function so this isolation property has a direct
 * unit test (main()'s own body stays untestable in isolation, per this file's existing caveat).
 *
 * Either handle may be `undefined` if startOrbits() above already logged that orbit's startup
 * failure and never produced a handle to stop.
 */
export function stopSchedulers(
  workloadsHandle: SchedulerHandle | undefined,
  networkHandle: SchedulerHandle | undefined,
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
