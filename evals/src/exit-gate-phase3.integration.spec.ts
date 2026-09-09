import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { JsonlAuditStore, parseVerdictFromEntry } from '@orbital/core';
import { createKubeClients, createTriageClient, createWorkloadsTrustedRegistry } from '@orbital/orbit-workloads';
import {
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import { createOpenAI } from '@ai-craft/agent-llm';
import { registerPrices } from '@ai-craft/agent-observer';
import { triggerRun, startFakeSlackStub } from '@orbital/orchestrator';
import { scoreVerdict, computeRecall } from './scorer.js';
import { startLocalTriageStub } from './stub-servers/local-triage-stub.js';
import { startByoVerdictStub } from './stub-servers/byo-verdict-stub.js';
import { CRASH_LOOP_NEW_IMAGE_FIXTURE } from './fixtures/crash-loop-new-image.fixture.js';
import { PRIVILEGED_POD_APPEARED_FIXTURE } from './fixtures/privileged-pod-appeared.fixture.js';
import { UNUSUAL_EGRESS_FIXTURE } from './fixtures/unusual-egress.fixture.js';
import { CLUSTER_ADMIN_SA_FIXTURE } from './fixtures/cluster-admin-sa.fixture.js';
import { LOCAL_TRIAGE_STUB_RESPONSES, BYO_VERDICT_STUB_RESPONSES } from './fixtures/stub-responses.js';

const NAMESPACE = 'orbital-evals';
const FIXTURES = [CRASH_LOOP_NEW_IMAGE_FIXTURE, PRIVILEGED_POD_APPEARED_FIXTURE, UNUSUAL_EGRESS_FIXTURE, CLUSTER_ADMIN_SA_FIXTURE];

function buildRegistry() {
  const { core, apps, rbac } = createKubeClients();
  return createWorkloadsTrustedRegistry([
    createListPodsTool(core), createListDeploymentsTool(apps), createListEventsTool(core),
    createReadPodLogsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
  ]);
}

describe('Phase 3 exit gate — real kind cluster', () => {
  const cleanupFns: Array<() => Promise<void>> = [];

  beforeAll(() => {
    // computeCost() (used by instrumentClient(), see P3.2) returns null — coalesced to 0 — for
    // any provider/model pair absent from @ai-craft/agent-observer's built-in price maps. This
    // exit gate's stub model ids ('stub-triage'/'stub-verdict') are intentionally NOT real,
    // priced models (they only exist to route to the local stub HTTP servers), so a real cost
    // assertion needs a real price for them. registerPrices() is the package's own exported,
    // public mechanism for exactly this — no invented API, no modification to the package's
    // source PRICE_MAP.
    registerPrices({
      'openai/stub-triage': { input: 2.5 / 1e6, output: 10.0 / 1e6 },
      'openai/stub-verdict': { input: 2.5 / 1e6, output: 10.0 / 1e6 },
    });
    execSync('kubectl wait --for=condition=Ready pod -l app=debug-tools -n orbital-evals --timeout=60s || true');
  }, 90_000);

  afterAll(async () => { for (const fn of cleanupFns) await fn(); });

  function cleanupAuditLog(auditLogPath: string) {
    cleanupFns.push(async () => {
      fs.rmSync(auditLogPath, { force: true });
      fs.rmSync(`${auditLogPath}.lock`, { force: true });
    });
  }

  test('one run over the planted incidents yields one verdict per incident (no duplicates), delivered to a fake Slack endpoint', async () => {
    const auditLogPath = path.join(os.tmpdir(), `orbital-phase3-exit-gate-${Date.now()}.jsonl`);
    cleanupAuditLog(auditLogPath);
    const store = new JsonlAuditStore(auditLogPath);
    const localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    const byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);
    const slackStub = await startFakeSlackStub();
    cleanupFns.push(localStub.close, byoStub.close, slackStub.close);

    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });

    const result = await triggerRun({
      namespace: NAMESPACE, registry: buildRegistry(), triageClient, verdictClient, store,
      slack: { webhookUrl: slackStub.url },
    });

    expect(result.delivered).toHaveLength(4);
    expect(result.inconclusive).toHaveLength(0);
    expect(result.deliveryFailures).toEqual([]);
    expect(slackStub.received).toHaveLength(4); // exactly one Slack POST per incident — proves "no duplicates"

    const chainResult = await store.verifyChain();
    expect(chainResult.valid).toBe(true);

    // Defense in depth (Task 4, not a new accept line): re-confirm Phase 2's already-proven
    // recall standard wasn't degraded by triggerRun()'s wrapping. Not asserted against a new
    // threshold here -- Phase 2's own exit gate already owns that accept line; this is a smoke
    // check, logged only.
    const verdictById = new Map<string, ReturnType<typeof parseVerdictFromEntry>>();
    for await (const entry of store.read()) {
      if (entry.tool !== 'verdict.append') continue;
      const verdict = parseVerdictFromEntry(entry);
      verdictById.set(verdict.id, verdict);
    }
    const scored = FIXTURES.map((fixture) => {
      const delivery = result.delivered.find((d) => d.investigationKind === fixture.investigationKind);
      const verdict = delivery ? verdictById.get(delivery.verdictId) : undefined;
      return verdict ? scoreVerdict(verdict, fixture) : { incidentId: fixture.incidentId, matched: false, reasons: ['no delivered verdict found'] };
    });
    console.log('Phase 3 exit-gate recall (smoke check):', computeRecall(scored), JSON.stringify(scored, null, 2));
  }, 60_000);

  test('a run whose budget is exhausted ends with Inconclusive verdicts, not a crash', async () => {
    const auditLogPath = path.join(os.tmpdir(), `orbital-phase3-exit-gate-budget-${Date.now()}.jsonl`);
    cleanupAuditLog(auditLogPath);
    const store = new JsonlAuditStore(auditLogPath);
    const localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    const byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);
    cleanupFns.push(localStub.close, byoStub.close);

    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });

    const result = await triggerRun({
      namespace: NAMESPACE, registry: buildRegistry(), triageClient, verdictClient, store,
      maxUsdPerRun: 0, // guaranteed halt before the first investigation
    });

    expect(result.inconclusive).toHaveLength(4);
    expect(result.inconclusive.every((i) => i.reason === 'budget')).toBe(true);
    const chainResult = await store.verifyChain();
    expect(chainResult.valid).toBe(true); // every Inconclusive verdict still went through appendVerdict()
  }, 60_000);

  test('cost per run is reported in the Prometheus exporter', async () => {
    const auditLogPath = path.join(os.tmpdir(), `orbital-phase3-exit-gate-cost-${Date.now()}.jsonl`);
    cleanupAuditLog(auditLogPath);
    const store = new JsonlAuditStore(auditLogPath);
    const localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    const byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);
    cleanupFns.push(localStub.close, byoStub.close);

    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });

    const result = await triggerRun({ namespace: NAMESPACE, registry: buildRegistry(), triageClient, verdictClient, store });

    const metricsRes = await fetch(`http://127.0.0.1:${result.prometheusPort}/metrics`);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain('agent_observer_cost_usd_total');
    // Not just "the metric name string is present" — parse the actual reported value(s) and
    // assert at least one is a real, non-zero number. registerPrices() in beforeAll gives
    // 'stub-triage'/'stub-verdict' a real price, so every recorded run_complete event's
    // computeCost() result is non-null and non-zero, proving accept line 3 in substance, not
    // just in letter.
    const costLines = metricsText
      .split('\n')
      .filter((line) => line.startsWith('agent_observer_cost_usd_total{'));
    expect(costLines.length).toBeGreaterThan(0);
    const costValues = costLines.map((line) => Number(line.split(' ').pop()));
    expect(costValues.some((v) => Number.isFinite(v) && v > 0)).toBe(true);
    expect(result.totalCostUsd).toBeGreaterThanOrEqual(0);
  }, 60_000);
});
