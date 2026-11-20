import * as fs from 'node:fs';
import { FeedbackEntrySchema, latestFeedback, type FeedbackEntry, type FeedbackInput } from '@orbital/core';

/** Upper bound on stored entries; beyond it the oldest are dropped on the next append. A tester rates a few hundred
 *  verdicts at most, so this only guards against a runaway client. */
export const FEEDBACK_MAX_ENTRIES = 5000;

export interface FeedbackStoreOptions {
  /** JSONL file (default in main.ts: /data/feedback.jsonl, next to the evidence log on the same volume). */
  path?: string;
  now?: () => Date;
}

/** Verdict ratings from the control room (ADR 0019). Append-only JSONL on the evidence-log volume; the evidence log
 *  itself stays verdicts and approvals only. Read on every list so a restart loses nothing; a missing file is empty,
 *  and a line that does not parse is skipped (a torn last line after a crash). Without a path it keeps entries in
 *  memory (tests, or an install without a writable volume). */
export class FeedbackStore {
  private readonly path?: string;
  private readonly now: () => Date;
  private memory: FeedbackEntry[] = [];

  constructor(opts: FeedbackStoreOptions = {}) {
    this.path = opts.path;
    this.now = opts.now ?? (() => new Date());
  }

  append(input: FeedbackInput): FeedbackEntry {
    const entry: FeedbackEntry = FeedbackEntrySchema.parse({ ...input, at: this.now().toISOString() });
    if (!this.path) {
      this.memory = [...this.memory, entry].slice(-FEEDBACK_MAX_ENTRIES);
      return entry;
    }
    const all = this.readAll();
    if (all.length >= FEEDBACK_MAX_ENTRIES) {
      // Rewrite with the newest entries only (tmp + rename, like the rotation store).
      const kept = [...all, entry].slice(-FEEDBACK_MAX_ENTRIES);
      const tmp = `${this.path}.tmp`;
      fs.writeFileSync(tmp, kept.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
      fs.renameSync(tmp, this.path);
    } else {
      fs.appendFileSync(this.path, JSON.stringify(entry) + '\n', { mode: 0o600 });
    }
    return entry;
  }

  /** Every stored entry, oldest first. */
  readAll(): FeedbackEntry[] {
    if (!this.path) return [...this.memory];
    let raw: string;
    try {
      raw = fs.readFileSync(this.path, 'utf8');
    } catch {
      return [];
    }
    const out: FeedbackEntry[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = FeedbackEntrySchema.safeParse(JSON.parse(line));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // torn or foreign line: skip it
      }
    }
    return out;
  }

  /** The current rating per verdict, newest first. */
  latest(): FeedbackEntry[] {
    return latestFeedback(this.readAll());
  }
}
