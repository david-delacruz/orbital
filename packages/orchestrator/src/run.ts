import { classifyFailure } from './failure-cause.js';
import type { KubeApiProbe } from './kube-probe.js';
import { buildTickSummary, countingRegistry, type ResourceTally } from './tick-summary.js';
import { classifyDiscoveryFailure } from './scope/namespace-lister.js';
import { scopedGate } from './scope/scoped-gate.js';
import {
  appendTickSummary, appendVerdictUnlessRepeat, computeFingerprint, BudgetGate, ContextGate, ModelOutputWrongShapeError, SubjectDeliveryGate, createRunObserver, DEFAULT_INVESTIGATION_TIMEOUT_MS,
  FAILURE_CAUSE, LOCAL_CLUSTER_ID, clusterScopedStore, scopeInputGate, stampCluster,
  type AuditStore, type DailyBudget, type InputGate, type RepeatIndex, type RunObserver, type TickSummary, type ToolRegistry, type Verdict,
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

/** The remote cluster a run observes (ADR 0013). Absent = the local cluster, whose behaviour is unchanged: the
 *  store, the input gate and every id are used as is. */
export interface RunCluster {
  id: string;
  /** Checked once before the run. A closed gate makes the run skip with no tool call, no model call, no
   *  spend and no record (the gate itself records its transitions). */
  gate?: { ready(): Promise<boolean> };
}

export interface RunConfig {
  namespace: string;
  /** Observe this remote cluster instead of the local one. `registry` must then be built from that cluster's
   *  KubeConfig and `dailyBudget` should be its composite (cluster cap inside the global cap). */
  cluster?: RunCluster;
  registry: ToolRegistry;
  triageClient: LLMClient;
  verdictClient: LLMClient;
  store: AuditStore;
  maxUsdPerRun?: number;
  investigationTimeoutMs?: number;
  now?: () => string;
  /** Monotonic-enough millisecond clock for the per-run wall-clock budget (default Date.now). */
  nowMs?: () => number;
  /** Called before each namespace of a multi-namespace run is entered (the liveness heartbeat). */
  heartbeat?: () => void;
  /** Aborted by the scheduler when it abandons this run after its deadline. From then on the run starts no new
   *  work and appends, marks, flushes and delivers nothing, so a late settle cannot double-append verdicts or
   *  corrupt the rotation store. An investigation already in flight cannot be cancelled and may still
   *  self-append its own verdict. Unset = never aborted (direct callers and tests). */
  signal?: AbortSignal;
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
  /** Shared by every orbit: holds back an alert about a service account another orbit already
   *  reported. The verdict itself is still stored; only Slack/webhook delivery is skipped. */
  subjectGate?: Pick<SubjectDeliveryGate, 'shouldDeliver'>;
  /** Stops a rescan from appending a verdict that repeats a recent one. Shared across runs. */
  repeatIndex?: RepeatIndex;
  /** Ids already delivered by this process: a repeat resolves to the earlier verdict, which is not sent twice. */
  deliveredVerdictIds?: Set<string>;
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
  /** Fairness memory (ADR 0011 amendment): per `<cluster>|<orbit>|<namespace>`, the kinds the per-run budget
   *  deferred last run, which the next run visits first. Defaults to a process-wide in-memory map (lost on
   *  restart); tests inject their own. */
  budgetDeferrals?: Map<string, string[]>;
  /** Multi-namespace scope (ADR 0011). Absent = legacy single namespace `namespace`, behaviour
   *  unchanged (bare input-gate keys, one tick per run with its namespace). When set, `namespace` is
   *  unused: the orbit run visits `resolve()`d namespaces in least-recently-visited order inside ONE
   *  BudgetGate, so per-orbit per-tick spend stays bounded by the per-run cap whatever N is. */
  scope?: {
    mode: 'all' | 'list' | 'selector';
    resolve(): Promise<string[]>;
    rotation: {
      order(orbit: string, namespaces: string[]): string[];
      markVisited(orbit: string, namespace: string): void;
      /** Drops entries for namespaces that left the scope (called with each successfully resolved scope). */
      prune?(orbit: string, inScope: string[]): void;
      /** Persists the marks once per run. */
      flush?(): void;
    };
    /** At most this many namespaces per run may make a model call; 0 = unlimited. */
    maxNamespacesPerRun: number;
    /** Wall-clock budget for one orbit run, in ms; 0 or unset = unlimited. Once spent, no new namespace is
     *  started (the first one always is) and the rest are deferred in rotation order. */
    maxRunMs?: number;
  };
}

const PROCESS_BUDGET_DEFERRALS = new Map<string, string[]>();

/** `kinds` with the previously budget-deferred ones first; otherwise the declared order (stable). */
function deferredFirst(kinds: readonly string[], deferred: readonly string[] | undefined): string[] {
  if (!deferred || deferred.length === 0) return [...kinds];
  return [...kinds.filter((k) => deferred.includes(k)), ...kinds.filter((k) => !deferred.includes(k))];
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
  /** Multi-namespace runs only: which namespaces were visited, which of those made a model call
   *  (billed), and which were left for the next tick (deferred, least recently visited first). */
  scope?: { visited: string[]; billed: string[]; deferred: string[] };
  /** The run did nothing because the remote cluster's gate was closed (ADR 0013 D11). */
  skipped?: 'cluster-unavailable';
}

/** Builds a schema-valid Inconclusive Verdict for a halted/timed-out/thrown investigation.
 *  affectedAsset only carries {namespace} -- the real subject was never resolved on this path. */
function buildInconclusiveVerdict(
  kind: string, namespace: string, reason: string, now: string, cause?: string, idWithNamespace = false,
  clusterId: string = LOCAL_CLUSTER_ID,
): Verdict {
  const why = cause ? `${reason} (${cause})` : reason;
  // Multi-namespace runs put the namespace in the id: the same kind can end up Inconclusive in
  // several namespaces within one millisecond. A remote cluster's id leads, so two clusters never collide
  // (ADR 0013 D13). Local ids are unchanged.
  const idParts = [clusterId === LOCAL_CLUSTER_ID ? '' : clusterId, kind, idWithNamespace ? namespace : '', now].filter(Boolean);
  return {
    id: `VRD-inconclusive-${idParts.join('-')}`,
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
    // Without a fingerprint the repeat guard can't recognise the same halted investigation on the
    // next tick (production, 2026-11: 85 of 96 Inconclusive verdicts were exact repeats).
    fingerprint: computeFingerprint({ orbit: 'Orchestrator', kind: `inconclusive:${kind}:${reason}`, namespace, asset: {} }),
  };
}

/** The one record written when a remote cluster enters a failing state (ADR 0013 D11): an Inconclusive from the
 *  Orchestrator, kind `cluster-reachability`, stamped with the cluster. `message` is a fixed sentence from the
 *  health reducer, never error text. */
export function buildClusterReachabilityRecord(clusterId: string, namespace: string, message: string, now: string): Verdict {
  return stampCluster(
    buildInconclusiveVerdict('cluster-reachability', namespace, 'error', now, message, false, clusterId),
    clusterId,
  );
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

  // A remote cluster (ADR 0013): its gate is checked first, so an unreachable cluster costs nothing and writes
  // nothing. Everything below reads/writes through views that stamp (store) or scope (input gate) for that
  // cluster; for the local cluster both are the original objects.
  const clusterId = config.cluster?.id ?? LOCAL_CLUSTER_ID;
  const remote = clusterId !== LOCAL_CLUSTER_ID;
  let clusterProbedOk = false;
  if (config.cluster?.gate) {
    if (!(await config.cluster.gate.ready())) {
      return {
        runId, delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: runObserver.prometheus.port,
        deliveryFailures: [], runFailures: [], skipped: 'cluster-unavailable',
      };
    }
    clusterProbedOk = true;
  }
  const store = clusterScopedStore(config.store, clusterId);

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
  // The gate's probe just read the remote API with the remote credential, so it is known to answer; the local
  // API probe (config.kubeProbe) is never wired for a remote run and would say nothing about it.
  let kubeApi: TickSummary['kubeApi'] = clusterProbedOk ? 'ok' : 'unknown';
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

  // Namespaces to visit. Legacy: exactly `config.namespace`. Multi: the resolved scope in
  // least-recently-visited order; a failing discovery is a fixed-cause run failure, never a verdict.
  const scope = config.scope;
  // Remote input-gate keys are <cluster>/<namespace>/<kind> (ADR 0013 D13); the per-namespace view below adds
  // the namespace in scope mode, so only the cluster is added here for it.
  const clusterGate = config.inputGate && remote
    ? scopeInputGate(config.inputGate, scope ? clusterId : `${clusterId}/${config.namespace}`)
    : config.inputGate;
  let namespaces: string[] = [config.namespace];
  let discoveryFailed = false;
  if (scope) {
    try {
      const resolved = await scope.resolve();
      scope.rotation.prune?.(orbit.kind, resolved);
      namespaces = scope.rotation.order(orbit.kind, resolved);
    } catch (err) {
      discoveryFailed = true;
      namespaces = [];
      const cause = classifyDiscoveryFailure(err);
      console.error(`[orchestrator] ${orbit.kind} scope: namespace discovery failed (${cause})`);
      runFailures.push({ investigationKind: '*', reason: 'namespace discovery failed' });
      tickFailed.push({ kind: 'namespace-discovery', reason: 'error', cause });
    }
    if (!discoveryFailed && namespaces.length === 0) {
      console.log(`[orchestrator] ${orbit.kind} scope: no namespaces in scope`);
    }
  }
  const aborted = (): boolean => config.signal?.aborted === true;
  const visited: string[] = [];
  const billed: string[] = [];
  const deferred: string[] = [];
  let namespacesEntered = 0;
  const nowMs = config.nowMs ?? Date.now;
  const runStartMs = nowMs();
  let halted = false; // the run budget halted, or the API is known to be blocked: start no more namespaces
  // ADR 0011 D-budget-deferral (legacy mode too, per the amendment): the per-run spend cap ended the run early.
  // That is a normal deferral, not a verdict: nothing is appended or delivered for the work left, only counted
  // (legacy mode still lists the kind as failed 'budget' in the tick, so investigation-health sees repeats).
  const budgetDeferrals = config.budgetDeferrals ?? PROCESS_BUDGET_DEFERRALS;
  let budgetHalted = false;
  let budgetSkippedKinds = 0;

  // NOTE: exactly one appendVerdictUnlessRepeat() call site below (awaited once, per iteration) -- each
  // failure branch only *builds* an Inconclusive Verdict and records its reason; the append
  // itself happens once, after
  // the branching, per iteration. Investigations still self-append their own successfully-returned
  // verdicts (never re-appended here); this file only ever appends Inconclusive verdicts.
  for (const ns of namespaces) {
    if (aborted()) break;
    if (scope) {
      const budgetBefore = await budgetGate.check();
      if (budgetBefore.halt) { halted = true; budgetHalted = true; }
      const limit = scope.maxNamespacesPerRun;
      const maxRunMs = scope.maxRunMs ?? 0;
      const outOfTime = maxRunMs > 0 && namespacesEntered > 0 && nowMs() - runStartMs >= maxRunMs;
      if (halted || dailyCapReached || outOfTime || (limit > 0 && billed.length >= limit)) {
        deferred.push(ns);
        continue;
      }
    }
    if (scope) {
      try {
        config.heartbeat?.(); // a long multi-namespace run must keep the liveness probe fresh between ticks
      } catch {
        // advisory: never let the heartbeat abort the run
      }
    }
    namespacesEntered++;
    const nsTally: ResourceTally = {}; // largest list per resource within this namespace; summed into `tally` below
    const capSkippedBefore = capSkipped;
    let modelCalls = 0;
    const gate = scope ? scopedGate(clusterGate, ns) : clusterGate;

    const deferralKey = `${clusterId}|${orbit.kind}|${ns}`;
    const deferredKinds: string[] = [];
    for (const kind of deferredFirst(orbit.investigationKinds, budgetDeferrals.get(deferralKey))) {
      if (aborted()) break;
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
          kind, ns, 'budget', nowFn(), FAILURE_CAUSE.dailyCap, !!scope, clusterId,
        );
        inconclusiveReason = 'budget';
      } else if (budgetCheck.halt) {
        // Defer this kind (and, as the spend only grows, the rest of this namespace) to the next tick, and
        // remember it so the next run visits it first. Legacy mode keeps reporting it as a failed 'budget' kind.
        halted = true;
        budgetHalted = true;
        budgetSkippedKinds++;
        deferredKinds.push(kind);
        if (!scope) tickFailed.push({ kind, reason: 'budget', cause: null });
        continue;
      } else if (kubeBlockedCause) {
        // The API server is known to be unreachable/unauthorised: say so now instead of waiting out
        // the investigation timeout, and do not remember this input as handled. In a multi-namespace
        // run only the first namespace records it; the rest wait (no N-fold flood of identical entries).
        halted = true;
        gate?.discard(kind);
        inconclusiveVerdict = buildInconclusiveVerdict(kind, ns, 'error', nowFn(), kubeBlockedCause, !!scope, clusterId);
        inconclusiveReason = 'error';
        tickFailed.push({ kind, reason: 'error', cause: kubeBlockedCause });
      } else {
        const contextGate = new ContextGate();
        const onModelCall = (): void => { modelCalls++; };
        const investigationCtx: InvestigationContext = {
          registry: countingRegistry(config.registry, nsTally),
          namespace: ns,
          triageClient: instrumentClient(config.triageClient, { budgetGate, contextGate, bus: runObserver.bus, runId, onModelCall }),
          verdictClient: instrumentClient(config.verdictClient, { budgetGate, contextGate, bus: runObserver.bus, runId, onModelCall }),
          store,
          now: config.now,
          inputGate: gate,
          repeatIndex: config.repeatIndex,
        };

        try {
          const verdict = await raceWithTimeout(
            orbit.runInvestigation(kind, investigationCtx),
            config.investigationTimeoutMs ?? DEFAULT_INVESTIGATION_TIMEOUT_MS,
          );
          // Finished, with or without a finding: this input has been handled, don't pay for it again.
          gate?.commit(kind);
          if (verdict) {
            findings++;
            collected.push({ investigationKind: kind, verdict: stampCluster(verdict, clusterId) });
          }
        } catch (err) {
          // A failure must NOT count as handled, or an outage (e.g. no credit) would be remembered
          // as "already seen" and the input would never be retried.
          gate?.discard(kind);
          const reason = err instanceof TimeoutError ? 'timeout' : err instanceof ContextGateHaltError ? 'context' : 'error';
          // Never log the raw error: provider 401 bodies can echo a partially masked API key. Only the
          // error class name and the fixed, classified cause are safe to emit.
          const errName = err instanceof Error ? err.name : typeof err;
          const cause = reason === 'error' ? classifyFailure(err) : undefined;
          // Schema field paths and issue codes only (never values), so a wrong-shape reply names what was wrong.
          const fields = err instanceof ModelOutputWrongShapeError ? ` [fields: ${err.issues.join(', ')}]` : '';
          console.error(`[orchestrator] investigation "${kind}" did not complete: ${reason} (${errName})${cause ? ` - ${cause}` : ''}${fields}`);
          inconclusiveVerdict = buildInconclusiveVerdict(kind, ns, reason, nowFn(), cause, !!scope, clusterId);
          inconclusiveReason = reason;
          tickFailed.push({ kind, reason, cause: cause ?? null });
        }
      }

      if (inconclusiveVerdict && inconclusiveReason && !aborted()) {
        try {
          inconclusiveVerdict = await appendVerdictUnlessRepeat(store, stampCluster(inconclusiveVerdict, clusterId), config.repeatIndex);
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

    if (aborted()) break; // abandoned: leave the rotation untouched

    if (deferredKinds.length > 0) budgetDeferrals.set(deferralKey, deferredKinds);
    else budgetDeferrals.delete(deferralKey);

    for (const [key, count] of Object.entries(nsTally) as Array<[keyof ResourceTally, number]>) {
      tally[key] = (tally[key] ?? 0) + count;
    }

    if (scope) {
      const attemptedHere = orbit.investigationKinds.length - (capSkipped - capSkippedBefore);
      if (attemptedHere === 0) {
        // Every kind was skipped by the daily cap: the namespace was not looked at, so it keeps its place in the rotation.
        deferred.push(ns);
      } else {
        visited.push(ns);
        scope.rotation.markVisited(orbit.kind, ns);
        if (modelCalls > 0) billed.push(ns);
      }
    }
  }

  if (aborted()) {
    // Abandoned by the scheduler: the work above is not recorded, delivered or counted.
    return {
      runId, delivered: [], inconclusive: [], totalCostUsd: budgetGate.estimatedUsd(),
      prometheusPort: runObserver.prometheus.port, deliveryFailures: [], runFailures,
    };
  }

  scope?.rotation.flush?.();
  if (budgetHalted) {
    // One fixed sentence per run: counts only, never a namespace name or cluster text.
    console.log(
      `[orchestrator] ${orbit.kind} run budget reached; deferred ${deferred.length} namespace(s) and ` +
      `${budgetSkippedKinds} kind(s) to the next tick`,
    );
  }

  const deduped = dedupBySubject(collected);
  const delivered: RunResult['delivered'] = [];
  const deliveryFailures: RunResult['deliveryFailures'] = [];

  for (const entry of deduped) {
    if (config.deliveredVerdictIds?.has(entry.verdict.id)) continue;
    if (config.subjectGate && !config.subjectGate.shouldDeliver(entry.verdict)) continue;
    let anyDelivery = false;
    const failuresBefore = deliveryFailures.length;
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
    if (anyDelivery) {
      // Only a delivery that went through is remembered: a failed one is tried again when the verdict returns.
      if (deliveryFailures.length === failuresBefore) config.deliveredVerdictIds?.add(entry.verdict.id);
      delivered.push({ investigationKind: entry.investigationKind, verdictId: entry.verdict.id });
    }
  }

  if (config.recordTickSummary) {
    try {
      const kinds = !scope ? orbit.investigationKinds.length
        : discoveryFailed ? 1
        : orbit.investigationKinds.length * namespacesEntered - budgetSkippedKinds;
      await appendTickSummary(store, buildTickSummary({
        orbit: orbit.kind as TickSummary['orbit'], startedAt, finishedAt: nowFn(),
        namespace: scope ? undefined : config.namespace,
        kinds, capSkipped, findings, failed: tickFailed,
        scope: scope
          ? {
            mode: scope.mode, total: namespaces.length, visited: visited.length, billed: billed.length, deferred: deferred.length,
            ...(budgetHalted ? { budgetHalted: true as const } : {}),
          }
          : undefined,
        kubeApi, dailyCapReached, tally,
      }));
    } catch (err) {
      // Never throw out of the run for a status record; the class name is the only safe thing to log.
      console.error('[orchestrator] tick summary append failed:', err instanceof Error ? err.name : typeof err);
      runFailures.push({ investigationKind: 'tick-summary', reason: 'tick summary append failed' });
    }
  }

  const runCostUsd = budgetGate.estimatedUsd();
  if (scope && namespaces.length > 0) {
    const cap = config.maxUsdPerRun === undefined ? 'none' : `$${config.maxUsdPerRun.toFixed(4)}`;
    console.log(
      `[orchestrator] ${orbit.kind} scope: visited=${visited.length}/${namespaces.length} ` +
      `billed=${billed.length} deferred=${deferred.length} cap=${cap}`,
    );
  }
  if (config.dailyBudget) {
    config.dailyBudget.record(runCostUsd);
    // Visible spend: this is the line to watch when asking "what is Orbital costing?". The figure
    // is an estimate (it prices triage at the verdict model's rate, so it errs high).
    console.log(
      `[orchestrator] ${orbit.kind}${remote ? `@${clusterId}` : ''} run est. cost $${runCostUsd.toFixed(4)}; ` +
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
    ...(scope ? { scope: { visited, billed, deferred } } : {}),
  };
}
