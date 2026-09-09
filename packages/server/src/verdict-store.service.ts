import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { JsonlAuditStore, parseVerdictFromEntry, type Verdict } from '@orbital/core';

export interface OrbitStatus {
  orbitName: string;
  status: 'has-finding' | 'clear';
  findingSummary: string;
}

export type VerdictStoreEvent =
  | { type: 'verdict'; verdict: Verdict }
  | { type: 'orbit-status'; status: OrbitStatus };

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
    let sawNew = false;
    for await (const entry of this.store.read({ fromSeq: this.lastSeq + 1 })) {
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
      sawNew = true;
      for (const listener of this.listeners) listener({ type: 'verdict', verdict });
    }
    if (sawNew) {
      const status = deriveOrbitStatus(this.list(), 'Workloads');
      for (const listener of this.listeners) listener({ type: 'orbit-status', status });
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
}
