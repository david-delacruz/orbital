import { fileURLToPath } from 'node:url';
import { createOpenAI } from '@ai-craft/agent-llm';
import { JsonlAuditStore, createRunObserver } from '@orbital/core';
import {
  createKubeClients, createTriageClient, createWorkloadsTrustedRegistry,
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
// Imported directly from their source modules (not via './index.js') so unit tests can
// vi.spyOn(runModule, 'triggerRun') / vi.spyOn(schedulerModule, 'startScheduler') and have the
// spy actually observed by the code below -- re-export bindings through a barrel file are not
// reliably interceptable the same way (see scheduler.spec.ts for the same direct-import pattern).
import { triggerRun, type RunConfig } from './run.js';
import { startScheduler, type SchedulerHandle } from './scheduler.js';
import { loadPolicyArtifact, optionalNumericEnv } from './load-config.js';
import { touchHeartbeat, DEFAULT_HEARTBEAT_PATH } from './heartbeat.js';

const DAY_MS = 1000 * 60 * 60 * 24;
const HOUR_MS = 1000 * 60 * 60;

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing required env var: ${name}`);
  return value;
}

function buildRegistry() {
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

  const runConfig = {
    namespace, registry: buildRegistry(), triageClient, verdictClient, store, runObserver,
    maxUsdPerRun: optionalNumericEnv('ORBITAL_MAX_USD_PER_RUN'),
    slack: slackWebhookUrl ? { webhookUrl: slackWebhookUrl, uiBaseUrl: process.env.ORBITAL_UI_BASE_URL } : undefined,
    webhook: webhookUrl ? { url: webhookUrl } : undefined,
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
  console.log(`[orchestrator] starting scheduler: namespace=${namespace} intervalMs=${intervalMs} retentionMaxAgeDays=${retentionMaxAgeDays || 'disabled'}`);
  const handle = await runInitialAndSchedule(intervalMs, runConfig, undefined, retention);

  const shutdown = (signal: string): void => {
    console.log(`[orchestrator] received ${signal}, stopping scheduler`);
    handle.stop();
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
): Promise<SchedulerHandle> {
  touchHeartbeat(heartbeatPath);
  await triggerRun(runConfig).catch((err) => console.error('[orchestrator] initial run failed:', err));
  return startScheduler(intervalMs, runConfig, heartbeatPath, retention);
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
