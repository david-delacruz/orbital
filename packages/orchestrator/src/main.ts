import { createOpenAI } from '@ai-craft/agent-llm';
import { JsonlAuditStore, createRunObserver } from '@orbital/core';
import {
  createKubeClients, createTriageClient, createWorkloadsTrustedRegistry,
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import { triggerRun, startScheduler } from './index.js';
import { loadPolicyArtifact, optionalNumericEnv } from './load-config.js';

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
  console.log(`[orchestrator] starting scheduler: namespace=${namespace} intervalMs=${intervalMs}`);
  // Fire the initial run first and let it fully settle before starting the interval timer
  // (rather than starting both independently) — otherwise a misconfigured tiny
  // ORBITAL_SCHEDULE_INTERVAL_MS could let the first scheduled tick race the initial manual
  // run. Sequencing them removes the race for any interval value, including a misconfigured
  // one, without needing a separate minimum-value guard.
  await triggerRun(runConfig).catch((err) => console.error('[orchestrator] initial run failed:', err));
  const handle = startScheduler(intervalMs, runConfig);

  const shutdown = (signal: string): void => {
    console.log(`[orchestrator] received ${signal}, stopping scheduler`);
    handle.stop();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[orchestrator] fatal startup error:', err);
  process.exit(1);
});
