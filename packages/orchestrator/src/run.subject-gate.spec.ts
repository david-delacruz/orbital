import { describe, test, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, SubjectDeliveryGate, ToolRegistry, type Verdict } from '@orbital/core';
import { triggerRun } from './run.js';
import { fakeLLMClient } from './test-helpers.js';

const CLIENT = fakeLLMClient();
const REGISTRY = new ToolRegistry();

function saVerdict(id: string, serviceAccount: string): Verdict {
  return {
    id, severity: 'HIGH', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: id, whatHappened: '', timeline: [], evidence: [],
    checked: [], recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: { namespace: 'ns', serviceAccount }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

describe('subject delivery gate (several orbits report one service account)', () => {
  const files: string[] = [];
  afterEach(() => {
    for (const f of files.splice(0)) {
      fs.rmSync(f, { force: true });
      fs.rmSync(`${f}.lock`, { force: true });
    }
  });

  async function run(serviceAccounts: string[], gate?: SubjectDeliveryGate) {
    const filePath = path.join(os.tmpdir(), `orch-subject-gate-${Date.now()}-${Math.random()}.jsonl`);
    files.push(filePath);
    const store = new JsonlAuditStore(filePath);
    const kinds = serviceAccounts.map((_, i) => `kind-${i}`);
    const runInvestigation = vi.fn(async (kind: string) => {
      const verdict = saVerdict(`VRD-${kind}`, serviceAccounts[kinds.indexOf(kind)]!);
      await store.append({ timestamp: verdict.issuedAt, actor: 'orbital-orchestrator', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });
    const result = await triggerRun({
      namespace: 'ns', store, registry: REGISTRY,
      orbit: { kind: 'fake', investigationKinds: kinds, runInvestigation },
      triageClient: CLIENT, verdictClient: CLIENT,
      webhook: { url: 'http://127.0.0.1:1' }, // unreachable: one failure per delivery attempted
      subjectGate: gate,
    });
    return { result, store };
  }

  test('without the gate every orbit alerts', async () => {
    const { result } = await run(['sa-a', 'sa-a', 'sa-a']);
    expect(result.deliveryFailures).toHaveLength(3);
  });

  test('with the gate the same service account alerts once, and every verdict is still stored', async () => {
    const { result, store } = await run(['sa-a', 'sa-a', 'sa-a'], new SubjectDeliveryGate());
    expect(result.deliveryFailures).toHaveLength(1);
    let stored = 0;
    for await (const e of store.read()) if (e.tool === 'verdict.append') stored++;
    expect(stored).toBe(3);
  });

  test('different service accounts each alert', async () => {
    const { result } = await run(['sa-a', 'sa-b', 'sa-a'], new SubjectDeliveryGate());
    expect(result.deliveryFailures).toHaveLength(2);
  });
});

describe('repeat verdicts are not delivered twice', () => {
  test('a verdict id that already went out is skipped; one whose delivery failed is tried again', async () => {
    const filePath = path.join(os.tmpdir(), `orch-repeat-${Date.now()}-${Math.random()}.jsonl`);
    const store = new JsonlAuditStore(filePath);
    try {
      const verdict = saVerdict('VRD-same', 'sa-a');
      const runOnce = (deliveredVerdictIds: Set<string>, webhookUrl: string) => triggerRun({
        namespace: 'ns', store, registry: REGISTRY,
        orbit: { kind: 'fake', investigationKinds: ['k'], runInvestigation: vi.fn(async () => verdict) },
        triageClient: CLIENT, verdictClient: CLIENT, webhook: { url: webhookUrl }, deliveredVerdictIds,
      });
      const seen = new Set<string>();
      const failed = await runOnce(seen, 'http://127.0.0.1:1');
      expect(failed.deliveryFailures).toHaveLength(1);
      expect(seen.has('VRD-same')).toBe(false); // failed: retried next time
      const again = await runOnce(seen, 'http://127.0.0.1:1');
      expect(again.deliveryFailures).toHaveLength(1);
      seen.add('VRD-same');
      const skipped = await runOnce(seen, 'http://127.0.0.1:1');
      expect(skipped.deliveryFailures).toHaveLength(0);
    } finally {
      fs.rmSync(filePath, { force: true });
      fs.rmSync(`${filePath}.lock`, { force: true });
    }
  });
});
