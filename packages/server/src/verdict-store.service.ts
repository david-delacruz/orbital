import { computeInvestigationHealth, latestPerOrbit, type InvestigationHealth } from './investigation-health.js';
import { staticNamespaceFromEnv } from './cluster/scope-resolver.js';
import { deriveSetupStatus, isOrbitStale, type SetupStatus } from './status/setup-status.js';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  JsonlAuditStore, auditHmacKeyFromEnv, LOCAL_CLUSTER_ID, clusterOf, parseVerdictFromEntry, parseApprovalEventFromEntry, parseTickSummaryFromEntry,
  DEFAULT_INVESTIGATION_TIMEOUT_MS,
  type Verdict, type ReadStats, type AuditEntry, type ApprovalLifecycleEvent, type TickSummary, type ApiServerStatus,
} from '@orbital/core';

export interface OrbitStatus {
  orbitName: string;
  status: 'has-finding' | 'clear';
  findingSummary: string;
}

/** Signal for the UI/health endpoint to distinguish "the orchestrator is genuinely dead/stuck"
 *  from "the browser's own connection to the server is flaky" (the latter is the pre-existing
 *  SSE feed-degraded indicator, OrbitalView.tsx). Derived from the evidence log's own most
 *  recent entry timestamp -- the shared emptyDir volume is the only signal `server` can see
 *  about `orchestrator`'s liveness beyond Kubernetes' own pod-level probes. */
export interface OrchestratorHealth {
  degraded: boolean;
  lastEntryAt: string | null;
  msSinceLastEntry: number | null;
  scheduleIntervalMs: number;
  /** Whether investigations are completing, not merely whether the orchestrator is alive. */
  investigations?: InvestigationHealth;
  /** What Orbital is doing right now (first scan, model setup, RBAC, spend cap...), from tick summaries. */
  setup?: SetupStatus;
}

/** REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): result of the periodic
 *  JsonlAuditStore.verifyChain() check -- distinct from getSkippedEntryCount()/getLastSkipAt()
 *  (which only detect unparseable/corrupt lines): verifyChain() additionally re-derives and
 *  compares each entry's hash + prevHash link, catching hash-chain tampering that a
 *  syntactically-valid-but-altered line would not trip. */
export interface ChainIntegrity {
  valid: boolean;
  corruptionDetected: boolean;
  brokenAt?: number;
  checkedAt: string;
}

export type VerdictStoreEvent =
  | { type: 'verdict'; verdict: Verdict }
  | { type: 'orbit-status'; status: OrbitStatus }
  | { type: 'orchestrator-health'; health: OrchestratorHealth }
  | { type: 'remediation-status'; event: ApprovalLifecycleEvent }
  | { type: 'error'; message: string };

const UNRESOLVED_STATUSES = new Set(['Open', 'Investigating']);

/** REM-FIX CRITICAL (post-close holistic recheck, finding 2): how many multiples of the
 *  configured scheduling interval must elapse with no new evidence-log entry before the
 *  orchestrator is considered degraded/stale. >1x alone would false-positive on ordinary
 *  per-tick jitter (investigation duration, cluster API latency); 2.5x gives real margin
 *  while still catching a genuinely dead/stuck orchestrator well before an operator would
 *  otherwise notice. */
const STALENESS_MULTIPLIER = 2.5;

/** REM-FIX MEDIUM (recheck of 44fcdb5): fixed buffer added on top of
 *  DEFAULT_INVESTIGATION_TIMEOUT_MS when computing the staleness threshold's floor -- covers
 *  ordinary poll-timing jitter (VerdictStoreService's own poll interval, clock skew) around the
 *  moment an investigation's timeout actually fires, so the floor doesn't trip the instant a
 *  timed-out investigation's own Inconclusive verdict is still in flight. */
const INVESTIGATION_TIMEOUT_MARGIN_MS = 30_000;

/** Ticks kept per orbit; the health and setup rules only read the newest one. */
const TICKS_PER_ORBIT = 8;

/** REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): how often (in poll ticks) to run the full
 *  JsonlAuditStore.verifyChain() chain-integrity check. verifyChain() re-reads and re-hashes
 *  the ENTIRE evidence log (unlike poll()'s own incremental `fromSeq`-bounded read), so it must
 *  not run on every tick -- that would make its cost grow unbounded with the log's size on a
 *  continuously-running install. Checked on the very first poll (so a fresh install gets an
 *  immediate signal) and every Nth tick after that. */
const CHAIN_CHECK_INTERVAL_POLLS = 30;

/** Pure — no I/O. Most recent (by issuedAt) unresolved verdict whose `timeline` touches
 *  `orbitName` wins; "no open findings" is the fixed clear-state summary text. */
export function deriveOrbitStatus(verdicts: Verdict[], orbitName: string): OrbitStatus {
  const relevant = verdicts
    .filter((v) => UNRESOLVED_STATUSES.has(v.status) && v.timeline.some((t) => t.orbit === orbitName))
    .sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : a.issuedAt > b.issuedAt ? -1 : 0));
  const latest = relevant[0];
  if (!latest) return { orbitName, status: 'clear', findingSummary: 'no open findings' };
  return { orbitName, status: 'has-finding', findingSummary: latest.title };
}

/** Pure — no I/O. `lastEntryAt` is the evidence log's most recently observed entry timestamp
 *  (null when nothing has been seen yet, e.g. right after startup -- never reported as
 *  degraded, since "no data yet" is not the same signal as "was alive, then went stale").
 *
 *  REM-FIX MEDIUM (recheck of 44fcdb5): the naive `scheduleIntervalMs * STALENESS_MULTIPLIER`
 *  threshold was never reconciled against a single investigation's own wall-clock timeout
 *  (`investigationTimeoutMs`, packages/orchestrator/src/run.ts's DEFAULT_INVESTIGATION_TIMEOUT_MS).
 *  Below an ~48s ORBITAL_SCHEDULE_INTERVAL_MS, the naive threshold falls under that timeout,
 *  so an entirely normal single run approaching it would false-positive the staleness banner.
 *  The effective threshold is never lower than the investigation timeout plus a fixed margin. */
export function computeOrchestratorHealth(
  lastEntryAt: string | null,
  scheduleIntervalMs: number,
  nowMs: number = Date.now(),
  investigationTimeoutMs: number = DEFAULT_INVESTIGATION_TIMEOUT_MS,
  ticks: readonly TickSummary[] = [],
): OrchestratorHealth {
  const latest = latestPerOrbit(ticks);
  if (latest.length > 0) {
    // DD9: with tick summaries, a quiet healthy cluster is proof of life (a tick is written every
    // run), so staleness is per orbit against its own cadence: degraded iff EVERY orbit that has
    // ticked is overdue. The 2.5x-since-any-entry rule below is only the fallback.
    return {
      degraded: latest.every((t) => isOrbitStale(t, nowMs, scheduleIntervalMs)),
      lastEntryAt,
      msSinceLastEntry: lastEntryAt === null ? null : Math.max(0, nowMs - new Date(lastEntryAt).getTime()),
      scheduleIntervalMs,
    };
  }
  if (lastEntryAt === null) {
    return { degraded: false, lastEntryAt: null, msSinceLastEntry: null, scheduleIntervalMs };
  }
  const msSinceLastEntry = Math.max(0, nowMs - new Date(lastEntryAt).getTime());
  const threshold = Math.max(
    scheduleIntervalMs * STALENESS_MULTIPLIER,
    investigationTimeoutMs + INVESTIGATION_TIMEOUT_MARGIN_MS,
  );
  const degraded = msSinceLastEntry > threshold;
  return { degraded, lastEntryAt, msSinceLastEntry, scheduleIntervalMs };
}

/**
 * Read-only, polling cache over the SAME JsonlAuditStore file the orchestrator container
 * writes to (Durable Decision 3 — shared emptyDir volume, same Pod). This is exactly the
 * "read-only instance... dashboard-serving gateway" scenario jsonl-store.ts's own doc comment
 * already names as an accepted trade-off; VerdictStoreService never calls append() and never
 * throws on a missing file (matches JsonlAuditStore.read()'s own ENOENT-tolerant contract).
 */
@Injectable()
export class VerdictStoreService implements OnModuleInit, OnModuleDestroy {
  private readonly store: JsonlAuditStore;
  private readonly cache = new Map<string, Verdict>();
  private readonly order: string[] = []; // verdict ids, newest-first
  private lastSeq = 0;
  private pollTimer?: ReturnType<typeof setInterval>;
  /** The in-pod API-server check, wired by the module (ADR 0012 D3); absent in unit tests. */
  private apiServerSource?: () => ApiServerStatus;
  private readonly listeners = new Set<(event: VerdictStoreEvent) => void>();
  // REM-FIX HIGH: re-entrancy guard — a slow tick's async work can outlive
  // this.pollIntervalMs, otherwise letting two poll() calls race on
  // lastSeq/cache/order and double-emit the same verdict to subscribers.
  private isPolling = false;
  // REM-FIX HIGH: local, packages/server-only observability for corrupt/
  // truncated trailing JSONL lines that JsonlAuditStore.read() (packages/core,
  // ADR-accepted behavior, not modified here) already silently skips. This
  // does not fix the underlying skip — it makes it visible for a future
  // health endpoint / UI to surface.
  private skippedEntryCount = 0;
  /** Corrupt lines seen in the whole file on the previous poll; see poll(). */
  private knownCorruptLines = 0;
  private lastSkipAt: string | null = null;
  // REM-FIX CRITICAL (post-close holistic recheck, finding 2): timestamp of the most recently
  // observed AuditEntry (any tool, not just verdict.append) -- the only liveness signal
  // `server` can see about `orchestrator` beyond Kubernetes' own pod-level probes. Feeds
  // getOrchestratorHealth()/computeOrchestratorHealth().
  private lastEntryAt: string | null = null;
  // P5.3: hash of the AuditEntry currently at `lastSeq`. Rotation-detection supplement --
  // `maxSeqThisRead < this.lastSeq` alone misses the edge case where a rotated segment happens
  // to reach the SAME seq count as the pre-rotation segment (e.g. exactly one entry on each
  // side of the rotation): maxSeqThisRead then equals this.lastSeq rather than being strictly
  // less, so that check alone never fires. Comparing the hash of whatever entry now sits at
  // `lastSeq` against the hash we recorded there last tick catches this: a genuine rotation
  // always starts a fresh chain (new prevHash lineage), so the entry now at that seq position
  // is provably a different entry even when its seq number coincidentally matches.
  private lastHash: string | null = null;
  // REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): last JsonlAuditStore.verifyChain() result
  // (throttled — see CHAIN_CHECK_INTERVAL_POLLS). null until the first poll has run it.
  private chainIntegrity: ChainIntegrity | null = null;
  private pollCount = 0;
  // Newest tick summaries per orbit (see TICKS_PER_ORBIT). Cleared when the live file rotates.
  private readonly ticks = new Map<string, TickSummary[]>();
  /** Remote clusters' ticks by cluster, then orbit. Never part of the local ticks. */
  private readonly remoteTicks = new Map<string, Map<string, TickSummary[]>>();

  constructor(
    auditLogPath: string = process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
    private readonly pollIntervalMs: number = Number(process.env.ORBITAL_POLL_INTERVAL_MS ?? 2000),
  ) {
    // REM-FIX MEDIUM (post-close holistic recheck, finding 5): this service never appends --
    // read-only, so it must never hold the single-writer advisory lock (see
    // JsonlAuditStoreOptions.readOnly's own doc comment).
    this.store = new JsonlAuditStore(auditLogPath, { readOnly: true, hmacKey: auditHmacKeyFromEnv() });
  }

  async onModuleInit(): Promise<void> {
    await this.poll();
    this.pollTimer = setInterval(() => {
      this.poll().catch((err) => console.error('[server] VerdictStore poll failed:', err));
    }, this.pollIntervalMs);
  }

  onModuleDestroy(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  private async poll(): Promise<void> {
    // REM-FIX HIGH: bail out if a previous tick is still in flight instead
    // of racing it on lastSeq/cache/order (see isPolling doc comment above).
    if (this.isPolling) return;
    this.isPolling = true;
    try {
      // REM-FIX HIGH: collect the distinct orbits touched by THIS tick's new
      // entries and emit 'orbit-status' for each one, instead of hardcoding
      // 'Workloads' — orchestrator-authored verdicts (e.g.
      // buildInconclusiveVerdict() in packages/orchestrator/src/run.ts) tag
      // their timeline entries orbit: 'Orchestrator', which was previously
      // silently missed.
      const touchedOrbits = new Set<string>();
      // REM-FIX CRITICAL (post-close holistic recheck, finding 1): a torn-write fragment glued
      // to the next real append is skipped WITHOUT a seq jump (the reused seq means the
      // seq-gap arithmetic below sees nothing) -- readStats is JsonlAuditStore's own direct
      // "did I skip anything on this read" signal, independent of seq arithmetic, so it also
      // catches that pattern.
      const readStats: ReadStats = { skippedLines: 0 };
      // P5.3: captured before anything below mutates this.lastSeq -- the seq position we're
      // checking for chain-identity continuity (see lastHash's own doc comment above).
      const lastSeqAtStart = this.lastSeq;
      // REM-style: unranged read (not { fromSeq: this.lastSeq + 1 }) so a retention-sweep
      // rotation (JsonlAuditStore.rotateIfExpired(), packages/core) that resets the live
      // file's seq counter back to 1 is DETECTABLE here -- a ranged read would silently filter
      // out every post-rotation entry forever, since they'd all have seq <= a now-stale
      // this.lastSeq. No added I/O cost: read() already reads+parses the whole file into
      // memory on every call regardless of the range filter (see jsonl-store.ts's read()).
      //
      // REM-FIX HIGH (silent-failure-hunter review of 54a28d4): materialize the entries once,
      // then run detection and processing as two SEPARATE passes over the same in-memory data
      // (costs nothing extra -- read() already parsed the whole file above). Pre-fix, detection
      // and processing/emission were interleaved in a single forward pass, but the cursor reset
      // only happened AFTER that pass completed -- so when a post-rotation segment already had
      // MORE entries than the pre-rotation lastSeq (M > N, e.g. a verdict burst landing right
      // after rotation), entries past the rotation-marker position satisfied
      // `entry.seq > this.lastSeq` against the still-STALE lastSeq within that SAME tick, got
      // emitted as "new", and then got reprocessed and emitted AGAIN once the reset actually
      // took effect next tick. Running detection to completion first, resetting the cursor
      // BEFORE processing runs, guarantees every entry in this tick is evaluated against the
      // correct (possibly just-reset) cursor exactly once.
      const entries: AuditEntry[] = [];
      for await (const entry of this.store.read(undefined, readStats)) {
        entries.push(entry);
      }

      let maxSeqThisRead = 0;
      let rotationDetected = false;
      for (const entry of entries) {
        maxSeqThisRead = Math.max(maxSeqThisRead, entry.seq);
        // P5.3: the entry now sitting at the seq position we last advanced past belongs to a
        // different chain than the one we recorded -- a rotation happened and (by coincidence)
        // the new segment reached the same seq count as the old one, so maxSeqThisRead alone
        // (checked below) would never dip below this.lastSeq.
        if (lastSeqAtStart > 0 && entry.seq === lastSeqAtStart && entry.hash !== this.lastHash) {
          rotationDetected = true;
        }
      }
      // Rotation-detection self-heal: if this tick's live file has a LOWER max seq than we've
      // already advanced past, OR the entry now at our previous seq position is provably a
      // different entry (rotationDetected -- same-seq-count coincidence, see above), the file
      // identity changed underneath us (a retention-sweep rotation renamed the old file away
      // and a fresh chain restarted at seq=1) -- reset the cursor BEFORE the processing pass
      // below runs, so the entries in THIS tick (not just the next one) reprocess the new
      // segment's entries as fresh, instead of silently filtering every one of them out forever
      // via a stale, now-meaningless lastSeq. maxSeqThisRead===0 means the file doesn't exist
      // yet (rotation just fired, no new append() has landed) -- nothing to reset to yet, next
      // tick will catch it once one has.
      if (rotationDetected || (maxSeqThisRead > 0 && maxSeqThisRead < this.lastSeq)) {
        // REM-FIX MEDIUM (silent-failure-hunter review of 54a28d4): this transition was silent,
        // unlike every other exceptional branch in this file (skip-gap detection, verifyChain()
        // failure, poll-level errors all log).
        console.warn('[server] VerdictStore detected a live-file rotation, resetting cursor');
        this.lastSeq = 0;
        this.lastHash = null;
        this.ticks.clear();
        this.remoteTicks.clear();
      }

      for (const entry of entries) {
        if (entry.seq <= this.lastSeq) continue; // already processed in a prior tick
        // REM-FIX HIGH: detect a gap in consecutive seq values — evidence
        // that JsonlAuditStore.read() (packages/core) silently skipped a
        // corrupt/truncated line between the previous entry we saw and this
        // one.
        if (entry.seq > this.lastSeq + 1) {
          this.skippedEntryCount += entry.seq - this.lastSeq - 1;
          this.lastSkipAt = new Date().toISOString();
        }
        this.lastSeq = entry.seq;
        this.lastHash = entry.hash;
        this.lastEntryAt = entry.timestamp;
        // Phase 6: approval-lifecycle entries (remediation.requested/approved/...) are a
        // parallel entry kind alongside verdict.append -- relay them to subscribers (the SSE
        // channel) independent of the verdict-specific handling below.
        // REM-FIX CRITICAL (cycle 5): parseApprovalEventFromEntry() throws via zod's .parse()
        // on a JSON-valid-but-schema-invalid approval-lifecycle line (torn/partial write) --
        // guarded the same way parseVerdictFromEntry() already is below, so one bad
        // approval-lifecycle entry can't propagate to poll()'s outer I/O-error catch and emit a
        // fatal {type:'error'} that closes every connected client's SSE connection.
        let approvalEvent: ApprovalLifecycleEvent | undefined;
        try {
          approvalEvent = parseApprovalEventFromEntry(entry);
        } catch (err) {
          console.error(`[server] skipping unparseable approval event entry seq=${entry.seq}:`, err);
        }
        if (approvalEvent) {
          for (const listener of this.listeners) listener({ type: 'remediation-status', event: approvalEvent });
        }
        // Tick summaries (orbital.tick) carry what each orbit run attempted, failed and read. A
        // malformed one is skipped and logged like a bad verdict; it must never emit a fatal error.
        let tick: TickSummary | undefined;
        try {
          tick = parseTickSummaryFromEntry(entry);
        } catch (err) {
          console.error(`[server] skipping invalid tick summary seq=${entry.seq}:`, err instanceof Error ? err.name : typeof err);
        }
        if (tick) this.pushTick(tick);
        if (entry.tool !== 'verdict.append') continue;
        let verdict: Verdict;
        try {
          verdict = parseVerdictFromEntry(entry);
        } catch (err) {
          console.error(`[server] skipping unparseable verdict entry seq=${entry.seq}:`, err);
          continue;
        }
        if (!this.cache.has(verdict.id)) this.order.unshift(verdict.id);
        this.cache.set(verdict.id, verdict);
        for (const timelineEntry of verdict.timeline) touchedOrbits.add(timelineEntry.orbit);
        for (const listener of this.listeners) listener({ type: 'verdict', verdict });
      }
      // read() re-parses the WHOLE file every poll, so a single permanent corrupt line (e.g. a
      // zero-filled hole left by an unclean shutdown) shows up in readStats on every tick. Counting
      // it each time made one old hole look like continuous corruption (72 "skips" in four minutes,
      // lastSkipAt always "now"). Only lines beyond the number already known are new. The baseline
      // follows the file down too, so a rotation that removed the corrupt line resets it.
      if (readStats.skippedLines > this.knownCorruptLines) {
        this.skippedEntryCount += readStats.skippedLines - this.knownCorruptLines;
        this.lastSkipAt = new Date().toISOString();
      }
      this.knownCorruptLines = readStats.skippedLines;
      for (const orbitName of touchedOrbits) {
        const status = deriveOrbitStatus(this.localVerdicts(), orbitName);
        for (const listener of this.listeners) listener({ type: 'orbit-status', status });
      }
      // REM-FIX CRITICAL (post-close holistic recheck, finding 2): emitted every tick,
      // independent of whether this tick saw any new entries -- staleness is specifically
      // about the ABSENCE of new entries over time, so it must keep being recomputed even
      // when nothing new arrived.
      const health = this.getOrchestratorHealth();
      for (const listener of this.listeners) listener({ type: 'orchestrator-health', health });

      // REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): run the full hash-chain integrity check
      // on the first poll and every CHAIN_CHECK_INTERVAL_POLLS-th tick after that -- consolidates
      // JsonlAuditStore.verifyChain() (previously wired to nothing) with the ReadStats-based
      // skip detection above, giving a tamper-detection signal that skip counting alone cannot.
      // Isolated in its own try/catch so a chain-check failure never taints the read-loop's own
      // 'error' event path above.
      this.pollCount++;
      if (this.pollCount % CHAIN_CHECK_INTERVAL_POLLS === 1) {
        try {
          const chainResult = await this.store.verifyChain();
          this.chainIntegrity = {
            valid: chainResult.valid,
            corruptionDetected: chainResult.corruptionDetected,
            brokenAt: chainResult.brokenAt,
            checkedAt: new Date().toISOString(),
          };
          if (!chainResult.valid) {
            console.error(`[server] evidence-log chain verification failed at seq=${chainResult.brokenAt}`);
          }
        } catch (err) {
          console.error('[server] verifyChain() check failed:', err);
        }
      }
    } catch (err) {
      // REM-FIX HIGH: a non-ENOENT read error (EACCES, I/O error, etc. —
      // JsonlAuditStore.read() already swallows ENOENT internally and never
      // throws it) must reach subscribers, not just this console log,
      // otherwise an already-open SSE connection stalls forever with no
      // client-visible signal (browsers' EventSource cannot detect or
      // reconnect from a frozen-but-open connection).
      console.error('[server] VerdictStore poll failed:', err);
      const message = err instanceof Error ? err.message : String(err);
      for (const listener of this.listeners) listener({ type: 'error', message });
    } finally {
      this.isPolling = false;
    }
  }

  list(): Verdict[] {
    return this.order.map((id) => this.cache.get(id)!);
  }

  getById(id: string): Verdict | undefined {
    return this.cache.get(id);
  }

  setApiServerSource(source: () => ApiServerStatus): void {
    this.apiServerSource = source;
  }

  currentOrbitStatus(orbitName: string): OrbitStatus {
    return deriveOrbitStatus(this.localVerdicts(), orbitName);
  }

  /** REM-FIX CRITICAL (post-close holistic recheck, finding 2): degraded once no evidence-log
   *  entry has been seen for more than STALENESS_MULTIPLIER x ORBITAL_SCHEDULE_INTERVAL_MS --
   *  the signal HealthController and the UI's degraded banner both read. */
  getOrchestratorHealth(nowMs: number = Date.now()): OrchestratorHealth {
    const scheduleIntervalMs = Number(process.env.ORBITAL_SCHEDULE_INTERVAL_MS ?? 60_000);
    const ticks = this.getTicks();
    // The local status reads local records only (ADR 0013 D17): a remote cluster's Inconclusive records and
    // ticks describe that cluster and must never turn the local cluster red.
    const localVerdicts = this.localVerdicts();
    return {
      ...computeOrchestratorHealth(this.lastEntryAt, scheduleIntervalMs, nowMs, DEFAULT_INVESTIGATION_TIMEOUT_MS, ticks),
      investigations: computeInvestigationHealth(localVerdicts, nowMs, scheduleIntervalMs, ticks),
      setup: deriveSetupStatus({
        verdicts: localVerdicts, ticks, nowMs, scheduleIntervalMs,
        namespace: staticNamespaceFromEnv(process.env),
        apiServer: this.apiServerSource?.(),
      }),
    };
  }

  /** The orbit rings, health and setup read local records only (ADR 0013 D17); a remote cluster has its own. */
  private localVerdicts(): Verdict[] {
    return this.list().filter((v) => clusterOf(v) === LOCAL_CLUSTER_ID);
  }

  private pushTick(tick: TickSummary): void {
    // Only local ticks feed the local health and setup rules. A remote cluster's ticks are kept apart, per
    // cluster, for its own presentation (investigationHealthFor / setupFor).
    const cluster = clusterOf(tick);
    const bucket = cluster === LOCAL_CLUSTER_ID ? this.ticks : this.remoteTicksOf(cluster);
    const list = bucket.get(tick.orbit) ?? [];
    list.push(tick);
    if (list.length > TICKS_PER_ORBIT) list.splice(0, list.length - TICKS_PER_ORBIT);
    bucket.set(tick.orbit, list);
  }

  private remoteTicksOf(cluster: string): Map<string, TickSummary[]> {
    let bucket = this.remoteTicks.get(cluster);
    if (!bucket) {
      bucket = new Map();
      this.remoteTicks.set(cluster, bucket);
    }
    return bucket;
  }

  private clusterRecords(cluster: string): { verdicts: Verdict[]; ticks: TickSummary[] } {
    const ticks = cluster === LOCAL_CLUSTER_ID ? this.getTicks() : [...(this.remoteTicks.get(cluster)?.values() ?? [])].flat();
    return { verdicts: this.list().filter((v) => clusterOf(v) === cluster), ticks };
  }

  /** The investigation health of one cluster, from that cluster's records and ticks only (ADR 0013 D17). */
  investigationHealthFor(cluster: string, nowMs: number = Date.now()): InvestigationHealth {
    const scheduleIntervalMs = Number(process.env.ORBITAL_SCHEDULE_INTERVAL_MS ?? 60_000);
    const { verdicts, ticks } = this.clusterRecords(cluster);
    return computeInvestigationHealth(verdicts, nowMs, scheduleIntervalMs, ticks);
  }

  /** The setup status of one cluster. The in-pod API-server check describes the local cluster only, so it is
   *  applied to `local` and left out for a remote cluster (its reachability is its ClusterHealth state). */
  setupFor(cluster: string, opts: { namespace: string | null }, nowMs: number = Date.now()): SetupStatus {
    const scheduleIntervalMs = Number(process.env.ORBITAL_SCHEDULE_INTERVAL_MS ?? 60_000);
    const { verdicts, ticks } = this.clusterRecords(cluster);
    return deriveSetupStatus({
      verdicts, ticks, nowMs, scheduleIntervalMs, namespace: opts.namespace,
      apiServer: cluster === LOCAL_CLUSTER_ID ? this.apiServerSource?.() : undefined,
    });
  }

  /** Every retained tick summary (up to the newest few per orbit). */
  getTicks(): TickSummary[] {
    return [...this.ticks.values()].flat();
  }

  /** The newest tick of each orbit. */
  latestTicks(): TickSummary[] {
    return latestPerOrbit(this.getTicks());
  }

  subscribe(fn: (event: VerdictStoreEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Count of AuditEntry seq values silently skipped by JsonlAuditStore.read()
   *  (corrupt/truncated lines) since this service started. Observability
   *  only — does not fix the underlying skip. */
  getSkippedEntryCount(): number {
    return this.skippedEntryCount;
  }

  /** ISO 8601 timestamp of the most recent detected seq gap, or null if none
   *  has been observed yet. */
  getLastSkipAt(): string | null {
    return this.lastSkipAt;
  }

  /** REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): most recent JsonlAuditStore.verifyChain()
   *  result (throttled, see CHAIN_CHECK_INTERVAL_POLLS), or null before the first poll has run
   *  it. */
  getChainIntegrity(): ChainIntegrity | null {
    return this.chainIntegrity;
  }
}
