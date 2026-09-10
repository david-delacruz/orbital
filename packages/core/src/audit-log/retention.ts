import * as fs from 'fs';
import * as path from 'path';
import { AuditEntry } from './types';

export interface PruneResult { segmentsDeleted: string[]; }

/** Pure — no I/O. Mirrors shouldRotate() in jsonl-store.ts's own age-math shape. */
export function shouldDeleteSegment(newestEntryTimestamp: string, maxAgeMs: number, nowMs: number): boolean {
  if (maxAgeMs <= 0) return false;
  return nowMs - new Date(newestEntryTimestamp).getTime() > maxAgeMs;
}

export interface ReadEntriesResult {
  entries: AuditEntry[];
  /** Count of lines that failed JSON.parse -- tracked so a PARTIALLY corrupt segment (some
   *  valid entries, some corrupt lines) is distinguishable from a fully-clean one. A segment's
   *  true age cannot be proven while any of its lines are unparseable, even if others parsed. */
  skippedCount: number;
}

function readEntriesSync(filePath: string): ReadEntriesResult {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'ENOENT') return { entries: [], skippedCount: 0 };
    // A non-ENOENT read failure (e.g. permission denied) previously rethrew, which would abort
    // the whole pruneExpiredSegments() sweep on one unreadable segment. Warn and treat this
    // segment as skipped/unprovable for this sweep instead -- never crash the caller's loop.
    console.warn(
      `[SHIELD] pruneExpiredSegments: could not read segment "${filePath}" -- skipping it this sweep:`,
      err
    );
    return { entries: [], skippedCount: 0 };
  }
  const entries: AuditEntry[] = [];
  let skippedCount = 0;
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as AuditEntry;
      // REM-FIX CRITICAL: a syntactically-valid-but-semantically-invalid timestamp (valid JSON,
      // e.g. {"timestamp":"garbage",...}) still parses fine here but produces NaN from
      // `new Date(parsed.timestamp).getTime()`. Pushing it into `entries` would later poison
      // `Math.max(...entries.map(...))` to NaN (Math.max with any NaN input always returns NaN),
      // and `new Date(NaN).toISOString()` throws -- uncaught, crashing the whole sweep. Treat it
      // exactly like a JSON.parse failure: count it toward skippedCount (reusing the
      // already-wired `skippedCount > 0` partial-corruption guard below), do NOT push it.
      if (Number.isNaN(new Date(parsed.timestamp).getTime())) {
        skippedCount++;
        continue;
      }
      entries.push(parsed);
    } catch {
      // Tolerated at the parse level (same skip-corrupt-lines contract as
      // JsonlAuditStore.read()), but counted -- a segment with ANY unparseable line (whether
      // ALL lines or just one) has its true age guarded below (never deleted blindly).
      skippedCount++;
    }
  }
  return { entries, skippedCount };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deletes whole `${filePath}.*.rotated.jsonl` archive segments (produced by
 * JsonlAuditStore.rotateIfExpired(), see jsonl-store.ts) once every entry in a segment is
 * provably older than maxAgeMs -- checked via the segment's TRUE NEWEST entry timestamp
 * (computed across ALL parsed entries, not assumed from file position -- entries are not
 * guaranteed to be appended in non-decreasing timestamp order; see jsonl-store.ts's
 * shouldRotate()/rotateIfExpired() doc comments for the same concurrent-tick race), so "newest
 * exceeds the threshold" implies every earlier entry in the same file does too. Never partially
 * rewrites a segment: a file is either left fully intact or deleted in full. Operates only on
 * already-rotated, frozen segments -- never touches the live file at `filePath` itself (that's
 * rotateIfExpired()'s job). A segment with any unparseable line -- fully corrupt (zero parseable
 * entries) or partially corrupt (some entries parsed, some didn't) -- is never deleted; its true
 * age cannot be fully proven.
 */
export function pruneExpiredSegments(
  filePath: string,
  maxAgeMs: number,
  now: number = Date.now(),
): PruneResult {
  const result: PruneResult = { segmentsDeleted: [] };
  if (maxAgeMs <= 0) return result;

  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  let dirEntries: string[];
  try {
    dirEntries = fs.readdirSync(dir);
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code !== 'ENOENT') {
      // ENOENT (directory genuinely doesn't exist yet) is benign -- nothing to warn about. Any
      // other error (permission denied, etc.) was previously swallowed with zero logging; warn
      // instead, matching this file's own readEntriesSync() convention for readFileSync.
      console.warn(
        `[SHIELD] pruneExpiredSegments: could not list directory "${dir}" -- skipping this sweep:`,
        err
      );
    }
    return result; // directory not readable (or doesn't exist yet) -- nothing more to do
  }
  const segmentPattern = new RegExp(`^${escapeRegExp(base)}\\..+\\.rotated\\.jsonl$`);
  for (const name of dirEntries.sort()) {
    if (!segmentPattern.test(name)) continue;
    const segmentPath = path.join(dir, name);
    const { entries, skippedCount } = readEntriesSync(segmentPath);
    if (entries.length === 0 && skippedCount === 0) {
      continue; // genuinely empty/unreadable segment -- nothing to prune, nothing to warn about
    }
    if (entries.length === 0 || skippedCount > 0) {
      // Fully corrupt (zero parseable entries) OR partially corrupt (skippedCount > 0 even
      // though some entries DID parse, e.g. 1 corrupt line + 1 valid old entry) -- either way,
      // this segment's true age cannot be fully proven from what parsed. Matches read()'s /
      // _readTail()'s / rotateIfExpired()'s own established warn-on-skip convention: without
      // this warning, "unprovable age, deliberately not pruned" is indistinguishable from
      // "nothing to prune yet".
      console.warn(
        `[SHIELD] pruneExpiredSegments: segment "${segmentPath}" has ${skippedCount} unparseable ` +
        `line(s) alongside ${entries.length} parsed entr${entries.length === 1 ? 'y' : 'ies'} -- ` +
        `retention cannot fully prove its age, it will not be pruned`
      );
      continue; // unproven age -- never delete blindly
    }
    // REM-FIX CRITICAL: use the TRUE newest timestamp across ALL parsed entries in the
    // segment -- not the positionally-last one. Entries are not guaranteed to be appended in
    // non-decreasing timestamp order (see jsonl-store.ts's shouldRotate()/rotateIfExpired() doc
    // comments for the same concurrent-tick race), so "last entry" and "newest entry" can differ.
    const newestMs = Math.max(...entries.map((e) => new Date(e.timestamp).getTime()));
    const newestTimestamp = new Date(newestMs).toISOString();
    if (shouldDeleteSegment(newestTimestamp, maxAgeMs, now)) {
      try {
        fs.unlinkSync(segmentPath);
        result.segmentsDeleted.push(segmentPath);
      } catch (err) {
        // An unguarded unlinkSync() failure here would abort the ENTIRE sweep, discarding
        // whatever was already successfully deleted before it. Warn and continue to the next
        // segment instead -- this segment is simply left in place for a future sweep to retry.
        console.warn(
          `[SHIELD] pruneExpiredSegments: failed to delete expired segment "${segmentPath}" -- ` +
          `leaving it in place, continuing sweep:`,
          err
        );
      }
    }
  }
  return result;
}
