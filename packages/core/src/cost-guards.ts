import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { canonicalize } from 'json-canonicalize';

/** Two guards that stop Orbital paying for work it has already done.
 *
 *  Orbital runs every investigation every 15 minutes and used to send the model the whole
 *  namespace each time: about 10 million triage tokens a day, almost all of it identical to the
 *  tick before, and the only spending cap was per run (about $96/day in the worst case). The
 *  InputGate skips the model call when what the investigation just read has not changed, and the
 *  DailyBudget is a hard ceiling per UTC day. */

/** Keys whose value changes on every poll without anything having changed. */
const VOLATILE_KEYS = new Set([
  'lastTimestamp', 'firstTimestamp', 'eventTime', 'creationTimestamp', 'startedAt', 'finishedAt',
  'startTime', 'lastTransitionTime', 'resourceVersion', 'count',
]);

function normalise(value: unknown): unknown {
  if (Array.isArray(value)) {
    // Order is not information: list calls return items in no stable order, and events are sorted
    // by a timestamp that changes. Sort by each item's canonical form.
    return value.map(normalise).sort((a, b) => {
      const ca = canonicalize(a);
      const cb = canonicalize(b);
      return ca < cb ? -1 : ca > cb ? 1 : 0;
    });
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (VOLATILE_KEYS.has(k)) continue;
      // A crash-looping pod bumps its restart count every few minutes. What matters is whether it
      // has ever restarted, not how many times: otherwise one chronic crash loop would defeat the
      // gate every tick.
      out[k] = k === 'restartCount' && typeof v === 'number' ? (v > 0 ? 'restarted' : 0) : normalise(v);
    }
    return out;
  }
  return value;
}

export function fingerprintInput(data: unknown): string {
  return createHash('sha256').update(canonicalize(normalise(data))).digest('hex');
}

export interface InputGateOptions {
  /** Even an unchanged input is re-sent after this long, so findings are refreshed and a
   *  resolved problem is noticed. 0 disables the gate entirely (every input is sent). */
  maxAgeMs: number;
  now?: () => number;
  /** Where to keep the last-seen hashes so a deploy or restart does not re-pay for every
   *  investigation. Optional; a missing, corrupt or unwritable file is never fatal. */
  statePath?: string;
}

interface Seen {
  hash: string;
  at: number;
}

export class InputGate {
  private readonly maxAgeMs: number;
  private readonly now: () => number;
  private readonly statePath?: string;
  private readonly committed = new Map<string, Seen>();
  private readonly pending = new Map<string, string>();

  constructor(opts: InputGateOptions) {
    this.maxAgeMs = opts.maxAgeMs;
    this.now = opts.now ?? Date.now;
    this.statePath = opts.statePath;
    this.load();
  }

  /** True when the investigation `kind` should skip its model call because `data` is the same as
   *  the last input it successfully processed. Otherwise the input is held as pending until the
   *  caller reports the outcome with commit() or discard(). */
  unchanged(kind: string, data: unknown, force = false): boolean {
    if (this.maxAgeMs <= 0) return false;
    const hash = fingerprintInput(data);
    const seen = this.committed.get(kind);
    if (!force && seen && seen.hash === hash && this.now() - seen.at < this.maxAgeMs) {
      const hoursAgo = ((this.now() - seen.at) / 3_600_000).toFixed(1);
      console.log(`[input-gate] "${kind}": input unchanged since the last successful model call ${hoursAgo}h ago, skipping`);
      // Nothing is in flight for this attempt: drop any hash a timed-out attempt left behind, or the
      // caller's commit() would promote an input that was never evaluated.
      this.pending.delete(kind);
      return true;
    }
    this.pending.set(kind, hash);
    return false;
  }

  /** A view of this gate for a manual scan: never skips, but commits and discards against the same
   *  baseline, so a scan the user asked for is not repeated by the next scheduled tick. */
  forced(): Pick<InputGate, 'unchanged' | 'commit' | 'discard'> {
    return {
      unchanged: (kind, data) => this.unchanged(kind, data, true),
      commit: (kind) => this.commit(kind),
      discard: (kind) => this.discard(kind),
    };
  }

  /** The investigation finished (with or without a finding): remember this input. */
  commit(kind: string): void {
    const hash = this.pending.get(kind);
    if (hash === undefined) return; // it was skipped, or the gate is off: nothing new to remember
    this.pending.delete(kind);
    this.committed.set(kind, { hash, at: this.now() });
    this.save();
  }

  /** The investigation failed (model error, timeout, budget): do NOT remember the input, or an
   *  outage would be mistaken for "already handled" and never retried. */
  discard(kind: string): void {
    this.pending.delete(kind);
  }

  private load(): void {
    if (!this.statePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as { entries?: Record<string, Seen> };
      for (const [kind, seen] of Object.entries(raw.entries ?? {})) {
        if (typeof seen?.hash === 'string' && typeof seen?.at === 'number') this.committed.set(kind, seen);
      }
    } catch {
      // No state yet, or unreadable: start empty. The only cost is one extra model call per kind.
    }
  }

  private save(): void {
    if (!this.statePath) return;
    try {
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: Object.fromEntries(this.committed) }));
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      console.warn('[input-gate] could not persist state, continuing in memory:', err instanceof Error ? err.message : err);
    }
  }
}

export interface DailyBudgetOptions {
  /** USD per UTC day. Undefined or 0 means no cap. */
  maxUsd?: number;
  now?: () => number;
  /** Where to keep the total of the day so a restart or `helm upgrade` does not reset the cap.
   *  Optional; a missing, corrupt or unwritable file is never fatal (logged once, then memory only). */
  statePath?: string;
}

export class DailyBudget {
  private readonly maxUsd: number;
  private readonly now: () => number;
  private readonly statePath?: string;
  private day = '';
  private spent = 0;
  private announced = false;
  private warned = false;

  constructor(opts: DailyBudgetOptions = {}) {
    this.maxUsd = opts.maxUsd ?? 0;
    this.now = opts.now ?? Date.now;
    this.statePath = opts.statePath;
    this.load();
  }

  private today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  private roll(): void {
    const today = this.today();
    if (today !== this.day) {
      this.day = today;
      this.spent = 0;
      this.announced = false;
    }
  }

  record(usd: number): void {
    this.roll();
    this.spent += usd;
    this.save();
  }

  spentToday(): number {
    this.roll();
    return this.spent;
  }

  exhausted(): boolean {
    this.roll();
    return this.maxUsd > 0 && this.spent >= this.maxUsd;
  }

  /** True only the first time it is called each day once exhausted, so callers can record the
   *  fact once instead of once per investigation per tick. */
  announceExhaustion(): boolean {
    this.roll();
    if (this.announced) return false;
    this.announced = true;
    return true;
  }

  private warnOnce(what: string, err: unknown): void {
    if (this.warned) return;
    this.warned = true;
    console.warn(`[daily-budget] ${what}`, err instanceof Error ? err.message : err);
  }

  private load(): void {
    if (!this.statePath) return;
    let raw: string;
    try {
      raw = fs.readFileSync(this.statePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.warnOnce('could not read spend state, starting the day at $0:', err);
      return; // no state yet: first start
    }
    try {
      const parsed = JSON.parse(raw) as { day?: unknown; spent?: unknown };
      if (typeof parsed.day !== 'string' || typeof parsed.spent !== 'number' || !Number.isFinite(parsed.spent) || parsed.spent < 0) {
        throw new Error('unexpected shape');
      }
      if (parsed.day === this.today()) {
        this.day = parsed.day;
        this.spent = parsed.spent;
      }
    } catch (err) {
      this.warnOnce('spend state is corrupt, starting the day at $0:', err);
    }
  }

  private save(): void {
    if (!this.statePath) return;
    try {
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, day: this.day, spent: this.spent }));
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      this.warnOnce('could not persist spend, continuing in memory:', err);
    }
  }
}
