import { createOpenAI } from '@ai-craft/agent-llm';
import { JsonlAuditStore } from '@orbital/core';
import {
  createKubeClients, createTriageClient, createWorkloadsTrustedRegistry,
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import { triggerRun, startScheduler } from './index.js';
import { loadPolicyArtifact } from './load-config.js';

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

  const runConfig = {
    namespace, registry: buildRegistry(), triageClient, verdictClient, store,
    maxUsdPerRun: process.env.ORBITAL_MAX_USD_PER_RUN ? Number(process.env.ORBITAL_MAX_USD_PER_RUN) : undefined,
    prometheusPort: Number(process.env.ORBITAL_PROMETHEUS_PORT ?? 9090),
    slack: slackWebhookUrl ? { webhookUrl: slackWebhookUrl, uiBaseUrl: process.env.ORBITAL_UI_BASE_URL } : undefined,
    webhook: webhookUrl ? { url: webhookUrl } : undefined,
  };

  const intervalMs = Number(process.env.ORBITAL_SCHEDULE_INTERVAL_MS ?? 60_000);
  console.log(`[orchestrator] starting scheduler: namespace=${namespace} intervalMs=${intervalMs}`);
  startScheduler(intervalMs, runConfig);
  // Fire once immediately so the very first scheduling interval doesn't have to be waited out
  // twice (matches the exit gate's "within one scheduling interval" accept line).
  await triggerRun(runConfig).catch((err) => console.error('[orchestrator] initial run failed:', err));
}

main().catch((err) => {
  console.error('[orchestrator] fatal startup error:', err);
  process.exit(1);
});
