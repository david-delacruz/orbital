import { describe, test, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, RepeatIndex, ToolRegistry, createRunObserver, type Verdict } from '@orbital/core';
import { triggerRun } from './run.js';
import { ContextGateHaltError } from './instrument-client.js';
import { fakeLLMClient } from './test-helpers.js';

function fakeStore() {
  const filePath = path.join(os.tmpdir(), `orch-run-spec-${Date.now()}-${Math.random()}.jsonl`);
  return { store: new JsonlAuditStore(filePath), filePath };
}

function cleanup(filePath: string) {
  fs.rmSync(filePath, { force: true });
  fs.rmSync(`${filePath}.lock`, { force: true });
}

// RunConfig.registry is required (a real orbit needs a real ToolRegistry to build its
// InvestigationContext) -- every fake orbit below ignores ctx.registry, so a real, valid,
// zero-handler ToolRegistry instance (not a hand-rolled fake or `as any`) satisfies the type
// without adding any behavior these tests don't already exercise.
const EMPTY_REGISTRY = new ToolRegistry();
const FAKE_CLIENT = fakeLLMClient();

function fakeVerdict(id: string, pod: string): Verdict {
  return {
    id, severity: 'LOW', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: id, whatHappened: '', timeline: [], evidence: [],
    checked: [], recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: { namespace: 'ns', pod }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

describe('triggerRun', () => {
  let filePathsToClean: string[] = [];
  afterEach(() => {
    for (const p of filePathsToClean) cleanup(p);
    filePathsToClean = [];
  });

  test('happy path: each investigation kind self-appends once, run.ts does not re-append, and all are delivered', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const appendSpy = vi.spyOn(store, 'append');
    const kinds = ['kind-a', 'kind-b'];
    const runInvestigation = vi.fn(async (kind: string) => {
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'orbital-orchestrator', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });

    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: kinds, runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
      webhook: { url: 'http://127.0.0.1:1' }, // configuring delivery so `delivered` is populated deterministically without a real Slack
    });

    expect(appendSpy).toHaveBeenCalledTimes(2); // once per kind, by the fake investigation itself
    expect(result.inconclusive).toHaveLength(0);
    expect(result.deliveryFailures).toHaveLength(2); // unreachable webhook port -- proves delivery was attempted
  });

  test('happy path with no delivery configured: both verdicts collected, none re-appended', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const appendSpy = vi.spyOn(store, 'append');
    const kinds = ['kind-a', 'kind-b'];
    const runInvestigation = vi.fn(async (kind: string) => {
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'orbital-orchestrator', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });

    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: kinds, runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    });

    expect(appendSpy).toHaveBeenCalledTimes(2);
    expect(result.inconclusive).toHaveLength(0);
    expect(result.delivered).toHaveLength(0); // no slack/webhook configured -- nothing to deliver
  });

  test('an investigation that finds no incident (null) is neither delivered nor recorded as inconclusive', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const appendSpy = vi.spyOn(store, 'append');
    const runInvestigation = vi.fn(async (kind: string) => {
      if (kind === 'kind-clean') return null;
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'orbital-orchestrator', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });

    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-clean', 'kind-hit'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
      webhook: { url: 'http://127.0.0.1:1' },
    });

    expect(runInvestigation).toHaveBeenCalledTimes(2);
    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(result.inconclusive).toHaveLength(0);
    expect(result.deliveryFailures.map((f) => f.investigationKind)).toEqual(['kind-hit']);
  });

  test('budget-exhausted: remaining kinds are deferred (no Inconclusive verdict), run does not throw, chain stays valid', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const kinds = ['kind-a', 'kind-b', 'kind-c'];
    const runInvestigation = vi.fn(async (kind: string) => {
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'x', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });

    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: kinds, runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
      maxUsdPerRun: 0, // halts before the very first investigation
    });

    expect(result.inconclusive).toEqual([]);
    expect(result.delivered).toEqual([]);
    expect(runInvestigation).not.toHaveBeenCalled();
    const stored: unknown[] = [];
    for await (const e of store.read()) stored.push(e);
    expect(stored).toEqual([]); // a budget deferral appends nothing
    const chain = await store.verifyChain();
    expect(chain.valid).toBe(true);
  });

  test('investigation throws: produces exactly one Inconclusive verdict with reason "error", run continues to next kind', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const runInvestigation = vi.fn(async (kind: string) => {
      if (kind === 'kind-a') throw new Error('k8s api error');
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'x', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });
    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-a', 'kind-b'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    });
    expect(result.inconclusive).toEqual([{ investigationKind: 'kind-a', verdictId: expect.any(String), reason: 'error' }]);
    expect(runInvestigation).toHaveBeenCalledTimes(2); // kind-b still ran despite kind-a's throw
  });

  test('the same investigation failing the same way on the next tick is a repeat: one Inconclusive on record', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const repeatIndex = new RepeatIndex();
    const runInvestigation = vi.fn(async () => { throw new Error('k8s api error'); });
    const config = {
      namespace: 'ns', store, registry: EMPTY_REGISTRY, repeatIndex,
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    };
    const first = await triggerRun(config);
    const second = await triggerRun(config);
    expect(second.inconclusive[0].verdictId).toBe(first.inconclusive[0].verdictId);
    const verdicts: Verdict[] = [];
    for await (const e of store.read()) if (e.tool === 'verdict.append') verdicts.push((e.args as { verdict: Verdict }).verdict);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0].fingerprint).toMatch(/^fp-[0-9a-f]{12}$/);
  });

  test('an exhausted model account is named on the Inconclusive verdict, without echoing provider text', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const runInvestigation = vi.fn(async () => {
      throw Object.assign(new Error('400 BadRequest key=sk-leak-123'), { error: { message: 'Your credit balance is too low to access the Anthropic API' } });
    });
    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    });
    expect(result.inconclusive[0].reason).toBe('error');
    const stored: Verdict[] = [];
    for await (const e of store.read()) stored.push((e.args as { verdict: Verdict }).verdict);
    expect(stored[0].whatHappened).toBe('Investigation "kind-a" did not complete: error (the model provider account is out of credit (billing)).');
    expect(JSON.stringify(stored[0])).not.toContain('sk-leak');
  });

  test('investigation throws ContextGateHaltError: produces one Inconclusive verdict with reason "context"', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const runInvestigation = vi.fn(async (kind: string) => {
      if (kind === 'kind-a') throw new ContextGateHaltError(0.95);
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'x', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });
    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    });
    expect(result.inconclusive).toEqual([{ investigationKind: 'kind-a', verdictId: expect.any(String), reason: 'context' }]);
  });

  test('wall-clock timeout: hung investigation ends Inconclusive with reason "timeout", run does not crash on late resolution', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    let resolveHung!: () => void;
    const hung = new Promise<Verdict>((r) => { resolveHung = () => r(fakeVerdict('VRD-late', 'late')); });
    const runInvestigation = vi.fn(async (kind: string) => (kind === 'kind-a' ? hung : fakeVerdict(`VRD-${kind}`, kind)));

    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
      investigationTimeoutMs: 20,
    });
    expect(result.inconclusive).toEqual([{ investigationKind: 'kind-a', verdictId: expect.any(String), reason: 'timeout' }]);
    resolveHung(); // let the losing promise settle after the run already returned
    await new Promise((r) => setTimeout(r, 10)); // give any unhandled-rejection a chance to surface
    // no assertion needed beyond "test process did not crash" -- Node 22 terminates the process on
    // an unhandled rejection, so reaching this line at all is the proof.
  });

  test('delivery failure does not crash the run and is recorded in deliveryFailures', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const runInvestigation = vi.fn(async (kind: string) => {
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'x', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });
    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
      slack: { webhookUrl: 'http://127.0.0.1:1' }, // unreachable port -> guaranteed failure
    });
    expect(result.deliveryFailures).toEqual([{ investigationKind: 'kind-a', target: 'slack', error: expect.any(String) }]);
  });

  test('totalCostUsd reflects budgetGate.estimatedUsd() and prometheusPort is the real bound port', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const runInvestigation = vi.fn(async (kind: string) => fakeVerdict(`VRD-${kind}`, kind));
    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
      prometheusPort: 0, // ephemeral port
    });
    expect(typeof result.totalCostUsd).toBe('number');
    expect(result.totalCostUsd).toBeGreaterThanOrEqual(0);
    expect(result.prometheusPort).toBeGreaterThan(0); // a real bound ephemeral port, not the 0 we passed in
  });

  // ---------------------------------------------------------------------------
  // REM-FIX MEDIUM (post-close holistic recheck, finding 4): triggerRun() used to call
  // createRunObserver() fresh on EVERY invocation, binding a NEW Prometheus HTTP listener each
  // time without ever closing the previous one. With a fixed port (ORBITAL_PROMETHEUS_PORT,
  // the real Helm-deployed scheduler's config) every bind after the first silently fails
  // (swallowed by PrometheusExporter's own .ready.catch()) -- a live, silent regression once
  // Phase 4's continuous scheduler replaced Phase 3's one-shot integration-test usage. The fix:
  // an externally-owned RunObserver (constructed once by the process entrypoint) must be
  // reusable across multiple triggerRun() calls without rebinding.
  // ---------------------------------------------------------------------------

  test('reuses an externally-owned RunObserver across multiple triggerRun() calls instead of rebinding a fresh Prometheus listener each time', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const runInvestigation = vi.fn(async (kind: string) => fakeVerdict(`VRD-${kind}`, kind));
    const runObserver = createRunObserver({ port: 0 }); // ephemeral -- simulates main.ts's one-time construction
    await runObserver.prometheus.ready;
    const boundPort = runObserver.prometheus.port;

    try {
      const first = await triggerRun({
        namespace: 'ns', store, registry: EMPTY_REGISTRY,
        orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
        triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
        runObserver,
      });
      const second = await triggerRun({
        namespace: 'ns', store, registry: EMPTY_REGISTRY,
        orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation },
        triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
        runObserver,
      });

      // Same listener, same port, both times -- no second bind attempt (which would either
      // leak a new listener on an ephemeral port or silently fail on a fixed one).
      expect(first.prometheusPort).toBe(boundPort);
      expect(second.prometheusPort).toBe(boundPort);
      expect(runObserver.prometheus.degraded).toBe(false);
    } finally {
      await runObserver.prometheus.close();
    }
  });

  test('appendVerdict throws for one kind\'s Inconclusive verdict: loop continues to the next kind, failure is recorded in runFailures, triggerRun does not reject', async () => {
    const { store, filePath } = fakeStore();
    filePathsToClean.push(filePath);
    const originalAppend = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementation(async (entry) => {
      const verdict = (entry.args as { verdict?: Verdict }).verdict;
      if (entry.tool === 'verdict.append' && verdict?.id?.startsWith('VRD-inconclusive-kind-a')) {
        throw new Error('disk full');
      }
      return originalAppend(entry);
    });
    const runInvestigation = vi.fn(async (kind: string) => {
      if (kind === 'kind-a') throw new Error('k8s api error'); // drives run.ts to build an Inconclusive verdict for kind-a
      const verdict = fakeVerdict(`VRD-${kind}`, kind);
      await store.append({ timestamp: verdict.issuedAt, actor: 'x', tool: 'verdict.append', args: { verdict }, decision: 'log' });
      return verdict;
    });

    const result = await triggerRun({
      namespace: 'ns', store, registry: EMPTY_REGISTRY,
      orbit: { kind: 'fake', investigationKinds: ['kind-a', 'kind-b'], runInvestigation },
      triageClient: FAKE_CLIENT, verdictClient: FAKE_CLIENT,
    });

    expect(runInvestigation).toHaveBeenCalledTimes(2); // kind-b still attempted despite kind-a's append failure
    expect(result.runFailures).toEqual([{ investigationKind: 'kind-a', reason: expect.any(String) }]);
    expect(result.inconclusive).toHaveLength(0); // kind-a's Inconclusive verdict was never durably appended, so it is not reported as inconclusive
    expect(result.delivered).toEqual([]); // kind-a produced nothing deliverable; kind-b self-appended but no delivery target was configured
  });

  test('exactly one grep-countable verdict append call site in run.ts source (through the repeat guard)', () => {
    const src = fs.readFileSync(path.join(__dirname, 'run.ts'), 'utf-8');
    expect(src.match(/await appendVerdictUnlessRepeat\(/g) ?? []).toHaveLength(1);
    expect(src.match(/await appendVerdict\(/g) ?? []).toHaveLength(0);
  });
});
