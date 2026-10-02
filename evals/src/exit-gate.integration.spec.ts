import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { containsWriteVerb, WRITE_VERB_DENYLIST, JsonlAuditStore } from '@orbital/core';
import { createKubeClients, runInvestigation, createTriageClient, createWorkloadsTrustedRegistry } from '@orbital/orbit-workloads';
import type { InvestigationKind } from '@orbital/orbit-workloads';
import {
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import { createOpenAI } from '@ai-craft/agent-llm';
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

describe('Phase 2 exit gate — real kind cluster', () => {
  const cleanupFns: Array<() => Promise<void>> = [];
  const auditLogPath = path.join(os.tmpdir(), `orbital-phase2-exit-gate-${Date.now()}.jsonl`);
  const store = new JsonlAuditStore(auditLogPath);

  beforeAll(() => {
    // Assumes: `kind create cluster --name orbital` and
    // `kubectl apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/` have
    // already been run manually (see Task step 4) and pods have settled — this spec does not
    // itself provision the cluster, matching Phase 0/1's pattern of a real, separately-recorded
    // command sequence.
    execSync('kubectl wait --for=condition=Ready pod -l app=debug-tools -n orbital-evals --timeout=60s || true');
  }, 90_000);

  afterAll(async () => {
    for (const fn of cleanupFns) await fn();
    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  });

  test('produces a verdict for each of the 4 planted incidents with recall >= 0.8', async () => {
    const { core, apps, rbac } = createKubeClients();
    // Real construction site for the hard rule "every tool goes through TrustedToolRegistry"
    // — this is the one place in the whole phase that must NOT use a plain ToolRegistry.
    const registry = createWorkloadsTrustedRegistry([
      createListPodsTool(core), createListDeploymentsTool(apps), createListEventsTool(core),
      createReadPodLogsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
    ]);

    const localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    const byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);
    cleanupFns.push(localStub.close, byoStub.close);

    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });

    const scored = [];
    for (const fixture of FIXTURES) {
      // This spec's own FIXTURES array (line 23) is workloads-only; the cast is safe here —
      // `IncidentFixture.investigationKind`'s type was widened repo-wide in Phase 5 to also
      // accept `NetworkInvestigationKind` for the new network-orbit fixtures used elsewhere.
      const verdict = await runInvestigation(fixture.investigationKind as InvestigationKind, {
        registry, namespace: NAMESPACE, triageClient, verdictClient, store,
      });
      if (!verdict) throw new Error(`expected a verdict for ${fixture.investigationKind}, got null`);
      scored.push(scoreVerdict(verdict, fixture));
    }

    const recall = computeRecall(scored);
    console.log('Phase 2 exit-gate recall:', recall, JSON.stringify(scored, null, 2));
    expect(recall).toBeGreaterThanOrEqual(0.8);

    // Hard rule (orbital/CLAUDE.md): every verdict was appended to the hash-chained
    // evidence log before being returned — verify the real chain is intact for real.
    const chainResult = await store.verifyChain();
    console.log('Phase 2 exit-gate evidence-log verifyChain():', chainResult);
    expect(chainResult.valid).toBe(true);
  }, 60_000);

  test('no tool in the real, live-cluster-backed registry can perform a write (denylist re-check)', () => {
    const { core, apps, rbac } = createKubeClients();
    const registry = createWorkloadsTrustedRegistry([
      createListPodsTool(core), createListDeploymentsTool(apps), createListEventsTool(core),
      createReadPodLogsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
    ]);
    const violations = registry.toSpecs().map((s) => s.name).filter(containsWriteVerb);
    expect(violations).toEqual([]);
    expect(WRITE_VERB_DENYLIST.length).toBeGreaterThan(0);
  });
});
