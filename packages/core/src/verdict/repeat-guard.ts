import type { AuditStore } from '../audit-log/types.js';
import { appendVerdict, parseVerdictFromEntry, VERDICT_TOOL } from './verdict-log.js';
import { clusterOf } from './cluster.js';
import type { Verdict } from './verdict.js';

export const DEFAULT_REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

interface Seen { verdict: Verdict; at: number }

/** Remembers the latest verdict written for each finding (cluster + fingerprint), so a rescan that
 *  reaches the same conclusion does not append the same report again.
 *
 *  A verdict is a repeat when the same fingerprint was written less than `windowMs` ago at the same
 *  severity. A change in severity, or a quiet day, writes a new verdict, so the log still shows when a
 *  finding got worse and that it is still there. Nothing in the log is edited or removed.
 *
 *  Seeded once from the log on first use, so a restart does not re-report everything. */
export class RepeatIndex {
  private seeded?: Promise<void>;
  private readonly latest = new Map<string, Seen>();

  constructor(
    private readonly windowMs: number = DEFAULT_REPEAT_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  private static key(v: Pick<Verdict, 'fingerprint' | 'cluster'>): string | undefined {
    return v.fingerprint ? `${clusterOf(v)}|${v.fingerprint}` : undefined;
  }

  private seed(store: AuditStore): Promise<void> {
    this.seeded ??= (async () => {
      for await (const entry of store.read()) {
        if (entry.tool !== VERDICT_TOOL) continue;
        try {
          this.remember(parseVerdictFromEntry(entry));
        } catch {
          // an unreadable entry is not a reason to stop writing verdicts
        }
      }
    })();
    return this.seeded;
  }

  private remember(verdict: Verdict): void {
    const key = RepeatIndex.key(verdict);
    if (!key) return;
    const at = Date.parse(verdict.issuedAt);
    if (Number.isNaN(at)) return;
    const prior = this.latest.get(key);
    if (!prior || at >= prior.at) this.latest.set(key, { verdict, at });
  }

  /** The verdict already on record for this finding, when `candidate` adds nothing to it. */
  async repeatOf(store: AuditStore, candidate: Verdict): Promise<Verdict | undefined> {
    await this.seed(store);
    const key = RepeatIndex.key(candidate);
    const prior = key ? this.latest.get(key) : undefined;
    if (!prior) return undefined;
    if (this.now() - prior.at >= this.windowMs) return undefined;
    return prior.verdict.severity === candidate.severity ? prior.verdict : undefined;
  }

  record(verdict: Verdict): void {
    this.remember(verdict);
  }
}

/** Appends `candidate` unless it repeats a verdict already on record, and returns the verdict that
 *  stands for the finding: the earlier one for a repeat, `candidate` otherwise. Without an index it
 *  always appends. */
export async function appendVerdictUnlessRepeat(
  store: AuditStore,
  candidate: Verdict,
  index?: RepeatIndex,
): Promise<Verdict> {
  if (index) {
    const prior = await index.repeatOf(store, candidate);
    if (prior) return prior;
  }
  await appendVerdict(store, candidate);
  index?.record(candidate);
  return candidate;
}
