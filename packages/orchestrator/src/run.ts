import { classifyFailure } from './failure-cause.js';
import type { KubeApiProbe } from './kube-probe.js';
import { buildTickSummary, countingRegistry, type ResourceTally } from './tick-summary.js';
import {
  appendTickSummary, appendVerdict, BudgetGate, ContextGate, createRunObserver, DEFAULT_INVESTIGATION_TIMEOUT_MS,
  FAILURE_CAUSE,
  type AuditStore, type DailyBudget, type InputGate, type RunObserver, type TickSummary, type ToolRegistry, type Verdict,
} from '@orbital/core';
import type { LLMClient } from '@ai-craft/agent-llm';
import type { InvestigationContext } from '@orbital/orbit-workloads';
import { runInvestigation as runWorkloadsInvestigation } from '@orbital/orbit-workloads';
import { instrumentClient, ContextGateHaltError } from './instrument-client.js';
import { dedupBySubject, type RunEntry } from './correlation.js';
import { deliverToSlack, type SlackDeliveryOpts } from './delivery/slack.js';
import { deliverToWebhook, type WebhookDeliveryOpts } from './delivery/webhook.js';
import { WORKLOADS_ORBIT } from './orbit-registry.js';

export class TimeoutError extends Error {}

interface OrbitLike {
  kind: string;
  investigationKinds: readonly string[];
  runInvestigation(kind: string, ctx: InvestigationContext): Promise<Verdict | null>;
}

export interface RunConfig {
  namespace: string;
  registry: ToolRegistry;
  triageClient: LLMClient;
  verdictClient: LLMClient;
  store: AuditStore;
  maxUsdPerRun?: number;
  investigationTimeoutMs?: number;
  now?: () => string;
  slack?: SlackDeliveryOpts;
  webhook?: WebhookDeliveryOpts;
  prometheusPort?: number;
  /**
   * REM-FIX MEDIUM (post-close holistic recheck, finding 4): the Prometheus HTTP listener
   * must be owned once per PROCESS, not once per triggerRun() call. Construct with
   * createRunObserver() ONCE in the process entrypoint (packages/orchestrator/src/main.ts)
   * and pass the SAME instance into every triggerRun() call (directly, or via
   * startScheduler()'s shared RunConfig) -- otherwise a long-running scheduler binds a fresh
   * listener every tick, which either leaks one listener per tick (ephemeral prometheusPort)
   * or silently fails every bind after the first (a fixed prometheusPort, the real
   * Helm-deployed config), since PrometheusExporter's own bind-failure handling swallows the
   * error into `.degraded`. When omitted, triggerRun() falls back to constructing its own via
   * `prometheusPort` -- unchanged, pre-fix behavior for a single ad-hoc/test call that doesn't
   * care about repeated invocations.
   */
  runObserver?: RunObserver;
  /** Injectable for tests; defaults to WORKLOADS_ORBIT + the real orbit-workloads dispatcher. */
  orbit?: OrbitLike;
  /**
   * Cost guard: skips an investigation's model call when what it just read is unchanged since its
   * last successful run. Like `runObserver`, build ONE per process and share it across every
   * triggerRun() call: it only works if it remembers the previous tick.
   */
  inputGate?: Pick<InputGate, 'unchanged' | 'commit' | 'discard'>;
  /** Cost guard: hard ceiling on estimated spend per UTC day, shared across every orbit and tick. */
  dailyBudget?: Pick<DailyBudget, 'exhausted' | 'announceExhaustion' | 'record' | 'spentToday'>;
  /** Appends one fixed-vocabulary `orbital.tick` summary to the evidence log after every run, so the
   *  server can tell what ran, what failed and why, and what was read even when nothing was found.
   *  Off unless set: only production wiring (main.ts) opts in, so direct triggerRun() callers keep
   *  their entry counts. */
  recordTickSummary?: boolean;
  /** Read-only check that the Kubernetes API answers (GET /version). `unreachable` or `unauthorized`
   *  fast-fails every kind with a fixed cause instead of waiting out the investigation timeout. */
  kubeProbe?: () => Promise<KubeApiProbe>;
}

export interface RunResult {
  runId: string;
  delivered: Array<{ investigationKind: string; verdictId: string }>;
  inconclusive: Array<{ investigationKind: string; verdictId: string; reason: 'budget' | 'timeout' | 'context' | 'error' }>;
  totalCostUsd: number;
  prometheusPort: number;
  deliveryFailures: Array<{ investigationKind: string; target: 'slack' | 'webhook'; error: string }>;
  /** Kinds whose Inconclusive-verdict `appendVerdict()` call itself threw (e.g. a disk-full or
   *  permission error in the underlying AuditStore). The loop still moves on to the next kind --
   *  these entries are the only record that this kind was skipped this tick, since a failed
   *  append means no verdict was ever durably recorded (so the kind is absent from
   *  `inconclusive` too). Optional (not required) so existing `RunResult` literals elsewhere in
   *  the codebase (e.g. scheduler.spec.ts's mocked `triggerRun` resolution) do not need updating
   *  for this field -- the real `triggerRun()` always populates it. */
  runFailures?: Array<{ investigationKind: string; reason: string }>;
}

/** Builds a schema-valid Inconclusive Verdict for a halted/timed-out/thrown investigation.
 *  affectedAsset only carries {namespace} -- the real subject was never resolved on this path. */
function buildInconclusiveVerdict(kind: string, namespace: string, reason: string, now: string, cause?: string): Verdict {
  const why = cause ? `${reason} (${cause})` : reason;
  return {
    id: `VRD-inconclusive-${kind}-${now}`,
    severity: 'LOW', confidence: 0,
    confidenceRationale: `Run halted before verdict authoring: ${reason}`,
    status: 'Inconclusive', issuedAt: now,
    title: `Inconclusive: ${kind}`,
    whatHappened: `Investigation "${kind}" did not complete: ${why}.`,
    timeline: [{ time: now, orbit: 'Orchestrator', summary: reason, detail: `Investigation halted: ${why}` }],
    evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible', reversibilityNote: 'No action was taken; investigation did not complete.' },
    affectedAsset: { namespace },
    investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

/** Races `promise` against a `ms` timeout. Attaches a no-op `.catch()` to `promise` itself so a
 *  late rejection after the timeout has already won does not crash the process with an unhandled
 *  rejection (Node 22 terminates on those) -- same defensive pattern as
 *  packages/core/src/prometheus-sink.ts's own `this.ready.catch(...)`. The losing promise is NOT
 *  cancelled (LLMClient.chat() has no abort signal). */
function raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`investigation exceeded ${ms}ms wall-clock timeout`)), ms);
  });
  return Promise.race([promise.finally(() => clearTimeout(timer)), timeout]);
}

/**
 * Fans out over the configured orbit's investigation kinds, wrapping each with a per-run
 * BudgetGate check + per-investigation ContextGate (via instrumentClient()) + wall-clock timeout.
 * Each investigation self-appends its own successfully-returned Verdict (see
 * packages/orbit-workloads/src/investigations/*.ts) -- this function NEVER re-appends a
 * successfully-returned verdict. It only constructs and appends a NEW Inconclusive verdict on the
 * budget-halt / context-halt / timeout / throw paths, via the single appendVerdict() call site
 * below.
 */
export async function triggerRun(config: RunConfig): Promise<RunResult> {
  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const nowFn = config.now ?? (() => new Date().toISOString());
  const orbit: OrbitLike = config.orbit ?? { ...WORKLOADS_ORBIT, runInvestigation: runWorkloadsInvestigation };

  // REM-FIX MEDIUM (post-close holistic recheck, finding 4): reuse the caller-owned observer
  // (see RunConfig.runObserver's doc comment) when provided, instead of always binding a fresh
  // listener. Awaiting an already-resolved `.ready` (the common case once main.ts owns it)
  // resolves immediately, so this stays correct either way.
  const runObserver = config.runObserver ?? createRunObserver({ port: config.prometheusPort ?? 0 });
  await runObserver.prometheus.ready.catch(() => undefined); // degraded flag already handles bind failure; never throw here

  const budgetGate = new BudgetGate({ maxUsd: config.maxUsdPerRun ?? Infinity, model: config.verdictClient.model.id });
  const collected: RunEntry[] = [];
  const inconclusive: RunResult['inconclusive'] = [];
  const runFailures: RunResult['runFailures'] = [];

  // Tick-summary bookkeeping (see RunConfig.recordTickSummary). Counts and fixed causes only.
  const startedAt = nowFn();
  const tally: ResourceTally = {};
  const tickFailed: TickSummary['failed'] = [];
  let capSkipped = 0;
  let dailyCapReached = false;
  let findings = 0;
  let kubeApi: TickSummary['kubeApi'] = 'unknown';
  if (config.kubeProbe) {
    try {
      kubeApi = await config.kubeProbe();
    } catch {
      kubeApi = 'unknown'; // the probe is advisory: never let it abort the run
    }
  }
  const kubeBlockedCause =
    kubeApi === 'unreachable' ? FAILURE_CAUSE.kubeUnreachable
    : kubeApi === 'unauthorized' ? FAILURE_CAUSE.kubeUnauthorized
    : undefined;

  // NOTE: exactly one appendVerdict() call site below (awaited once, per iteration) -- each
  // failure branch only *builds* an Inconclusive Verdict and records its reason; the append
  // itself happens once, after
  // the branching, per iteration. Investigations still self-append their own successfully-returned
  // verdicts (never re-appended here); this file only ever appends Inconclusive verdicts.
  for (const kind of orbit.investigationKinds) {
    let inconclusiveVerdict: Verdict | undefined;
    let inconclusiveReason: RunResult['inconclusive'][number]['reason'] | undefined;

    const budgetCheck = await budgetGate.check();
    if (config.dailyBudget?.exhausted()) {
      // Paused for the day. Record it ONCE (not once per investigation per tick, which would
      // refill the store with ~1,000 identical entries a day); later calls skip silently.
      // Either way nothing was attempted: the announcement is not counted as a failure in the tick.
      dailyCapReached = true;
      capSkipped++;
      if (!config.dailyBudget.announceExhaustion()) continue;
      inconclusiveVerdict = buildInconclusiveVerdict(
        kind, config.namespace, 'budget', nowFn(), FAILURE_CAUSE.dailyCap,
      );
      inconclusiveReason = 'budget';
    } else if (budgetCheck.halt) {
      inconclusiveVerdict = buildInconclusiveVerdict(kind, config.namespace, 'budget', nowFn());
      inconclusiveReason = 'budget';
      tickFailed.push({ kind, reason: 'budget', cause: null });
    } else if (kubeBlockedCause) {
      // The API server is known to be unreachable/unauthorised: say so now instead of waiting out
      // the investigation timeout, and do not remember this input as handled.
      config.inputGate?.discard(kind);
      inconclusiveVerdict = buildInconclusiveVerdict(kind, config.namespace, 'error', nowFn(), kubeBlockedCause);
      inconclusiveReason = 'error';
      tickFailed.push({ kind, reason: 'error', cause: kubeBlockedCause });
    } else {
      const contextGate = new ContextGate();
      const investigationCtx: InvestigationContext = {
        registry: countingRegistry(config.registry, tally),
        namespace: config.namespace,
        triageClient: instrumentClient(config.triageClient, { budgetGate, contextGate, bus: runObserver.bus, runId }),
        verdictClient: instrumentClient(config.verdictClient, { budgetGate, contextGate, bus: runObserver.bus, runId }),
        store: config.store,
        now: config.now,
        inputGate: config.inputGate,
      };

      try {
        const verdict = await raceWithTimeout(
          orbit.runInvestigation(kind, investigationCtx),
          config.investigationTimeoutMs ?? DEFAULT_INVESTIGATION_TIMEOUT_MS,
        );
        // Finished, with or without a finding: this input has been handled, don't pay for it again.
        config.inputGate?.commit(kind);
        if (verdict) {
          findings++;
          collected.push({ investigationKind: kind, verdict });
        }
      } catch (err) {
        // A failure must NOT count as handled, or an outage (e.g. no credit) would be remembered
        // as "already seen" and the input would never be retried.
        config.inputGate?.discard(kind);
        const reason = err instanceof TimeoutError ? 'timeout' : err instanceof ContextGateHaltError ? 'context' : 'error';
        // Never log the raw error: provider 401 bodies can echo a partially masked API key. Only the
        // error class name and the fixed, classified cause are safe to emit.
        const errName = err instanceof Error ? err.name : typeof err;
        const cause = reason === 'error' ? classifyFailure(err) : undefined;
        console.error(`[orchestrator] investigation "${kind}" did not complete: ${reason} (${errName})${cause ? ` - ${cause}` : ''}`);
        inconclusiveVerdict = buildInconclusiveVerdict(kind, config.namespace, reason, nowFn(), cause);
        inconclusiveReason = reason;
        tickFailed.push({ kind, reason, cause: cause ?? null });
      }
    }

    if (inconclusiveVerdict && inconclusiveReason) {
      try {
        await appendVerdict(config.store, inconclusiveVerdict);
        inconclusive.push({ investigationKind: kind, verdictId: inconclusiveVerdict.id, reason: inconclusiveReason });
        collected.push({ investigationKind: kind, verdict: inconclusiveVerdict });
      } catch (err) {
        // The append itself failed (e.g. disk-full/permission error in the underlying
        // AuditStore) -- do not let this abort the whole run. Nothing was durably recorded for
        // this kind, so it must NOT be pushed into `inconclusive`/`collected` (verdicts are only
        // ever delivered after a successful append). Record it in `runFailures` instead and move
        // on to the next investigation kind.
        console.error(`[orchestrator] failed to append Inconclusive verdict for "${kind}" (reason: ${inconclusiveReason}):`, err);
        runFailures.push({ investigationKind: kind, reason: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  const deduped = dedupBySubject(collected);
  const delivered: RunResult['delivered'] = [];
  const deliveryFailures: RunResult['deliveryFailures'] = [];

  for (const entry of deduped) {
    let anyDelivery = false;
    if (config.slack) {
      anyDelivery = true;
      const res = await deliverToSlack(entry.verdict, config.slack);
      if (!res.ok) {
        console.error(`[orchestrator] Slack delivery failed for ${entry.verdict.id}:`, res.error);
        deliveryFailures.push({ investigationKind: entry.investigationKind, target: 'slack', error: res.error! });
      }
    }
    if (config.webhook) {
      anyDelivery = true;
      const res = await deliverToWebhook(entry.verdict, config.webhook);
      if (!res.ok) {
        console.error(`[orchestrator] Webhook delivery failed for ${entry.verdict.id}:`, res.error);
        deliveryFailures.push({ investigationKind: entry.investigationKind, target: 'webhook', error: res.error! });
      }
    }
    if (anyDelivery) delivered.push({ investigationKind: entry.investigationKind, verdictId: entry.verdict.id });
  }

  if (config.recordTickSummary) {
    try {
      await appendTickSummary(config.store, buildTickSummary({
        orbit: orbit.kind as TickSummary['orbit'], startedAt, finishedAt: nowFn(), namespace: config.namespace,
        kinds: orbit.investigationKinds.length, capSkipped, findings, failed: tickFailed,
        kubeApi, dailyCapReached, tally,
      }));
    } catch (err) {
      // Never throw out of the run for a status record; the class name is the only safe thing to log.
      console.error('[orchestrator] tick summary append failed:', err instanceof Error ? err.name : typeof err);
      runFailures.push({ investigationKind: 'tick-summary', reason: 'tick summary append failed' });
    }
  }

  const runCostUsd = budgetGate.estimatedUsd();
  if (config.dailyBudget) {
    config.dailyBudget.record(runCostUsd);
    // Visible spend: this is the line to watch when asking "what is Orbital costing?". The figure
    // is an estimate (it prices triage at the verdict model's rate, so it errs high).
    console.log(
      `[orchestrator] ${orbit.kind} run est. cost $${runCostUsd.toFixed(4)}; ` +
      `today $${config.dailyBudget.spentToday().toFixed(4)}`,
    );
  }

  return {
    runId,
    delivered,
    inconclusive,
    totalCostUsd: runCostUsd,
    prometheusPort: runObserver.prometheus.port,
    deliveryFailures,
    runFailures,
  };
}
