import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { JsonlAuditStore, parseVerdictFromEntry, type Verdict } from '@orbital/core';

export interface OrbitStatus {
  orbitName: string;
  status: 'has-finding' | 'clear';
  findingSummary: string;
}

export type VerdictStoreEvent =
  | { type: 'verdict'; verdict: Verdict }
  | { type: 'orbit-status'; status: OrbitStatus }
  | { type: 'error'; message: string };

const UNRESOLVED_STATUSES = new Set(['Open', 'Investigating']);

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
  private lastSkipAt: string | null = null;

  constructor(
    auditLogPath: string = process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
    private readonly pollIntervalMs: number = Number(process.env.ORBITAL_POLL_INTERVAL_MS ?? 2000),
  ) {
    this.store = new JsonlAuditStore(auditLogPath);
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
      for await (const entry of this.store.read({ fromSeq: this.lastSeq + 1 })) {
        // REM-FIX HIGH: detect a gap in consecutive seq values — evidence
        // that JsonlAuditStore.read() (packages/core) silently skipped a
        // corrupt/truncated line between the previous entry we saw and this
        // one.
        if (entry.seq > this.lastSeq + 1) {
          this.skippedEntryCount += entry.seq - this.lastSeq - 1;
          this.lastSkipAt = new Date().toISOString();
        }
        this.lastSeq = entry.seq;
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
      for (const orbitName of touchedOrbits) {
        const status = deriveOrbitStatus(this.list(), orbitName);
        for (const listener of this.listeners) listener({ type: 'orbit-status', status });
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

  currentOrbitStatus(orbitName: string): OrbitStatus {
    return deriveOrbitStatus(this.list(), orbitName);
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
}
