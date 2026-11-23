import type { AuditStore } from '../audit-log/types.js';
import { appendVerdict, parseVerdictFromEntry, VERDICT_TOOL } from './verdict-log.js';
import { clusterOf } from './cluster.js';
import type { Verdict } from './verdict.js';

export const DEFAULT_REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

interface Seen { verdict: Verdict; at: number }

const SEVERITY_RANK: Record<Verdict['severity'], number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

/** Remembers the verdicts written for each finding (cluster + fingerprint), so a rescan that
 *  reaches the same conclusion does not append the same report again.
 *
 *  A verdict is a repeat when the same fingerprint was written less than `windowMs` ago and its
 *  severity is not above the highest severity written for that fingerprint in the window. The
 *  verdict model rates one finding MEDIUM on one scan and HIGH on the next; comparing with the
 *  last severity only let every flip through (production, 2026-11: 514 verdicts for 14 findings).
 *  A real escalation above that peak, or a quiet window, writes a new verdict, so the log still
 *  shows when a finding got worse and that it is still there. Nothing in the log is edited or removed.
 *
 *  Seeded once from the log on first use, so a restart does not re-report everything. */
export class RepeatIndex {
  private seeded?: Promise<void>;
  /** Written verdicts per finding, oldest first, trimmed to one window behind the newest. */
  private readonly written = new Map<string, Seen[]>();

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
    const list = this.written.get(key) ?? [];
    let i = list.length;
    while (i > 0 && list[i - 1].at > at) i--;
    list.splice(i, 0, { verdict, at });
    const horizon = list[list.length - 1].at - this.windowMs;
    while (list.length > 1 && list[0].at < horizon) list.shift();
    this.written.set(key, list);
  }

  /** The verdict already on record for this finding, when `candidate` adds nothing to it. */
  async repeatOf(store: AuditStore, candidate: Verdict): Promise<Verdict | undefined> {
    await this.seed(store);
    const key = RepeatIndex.key(candidate);
    const list = key ? this.written.get(key) : undefined;
    if (!list?.length) return undefined;
    const since = this.now() - this.windowMs;
    const recent = list.filter((s) => s.at > since);
    if (!recent.length) return undefined;
    const peak = Math.max(...recent.map((s) => SEVERITY_RANK[s.verdict.severity]));
    if (SEVERITY_RANK[candidate.severity] > peak) return undefined;
    return recent[recent.length - 1].verdict;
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
