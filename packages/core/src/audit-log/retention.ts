import * as fs from 'fs';
import * as path from 'path';
import { AuditEntry } from './types';

export interface PruneResult { segmentsDeleted: string[]; }

/** Pure — no I/O. Mirrors shouldRotate() in jsonl-store.ts's own age-math shape. */
export function shouldDeleteSegment(newestEntryTimestamp: string, maxAgeMs: number, nowMs: number): boolean {
  if (maxAgeMs <= 0) return false;
  return nowMs - new Date(newestEntryTimestamp).getTime() > maxAgeMs;
}

function readEntriesSync(filePath: string): AuditEntry[] {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'ENOENT') return [];
    throw err;
  }
  const entries: AuditEntry[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as AuditEntry);
    } catch {
      // Tolerated -- same skip-corrupt-lines contract as JsonlAuditStore.read(). A segment
      // with NO parseable entries is separately guarded below (never deleted blindly).
    }
  }
  return entries;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deletes whole `${filePath}.*.rotated.jsonl` archive segments (produced by
 * JsonlAuditStore.rotateIfExpired(), see jsonl-store.ts) once every entry in a segment is
 * provably older than maxAgeMs -- checked via the segment's NEWEST (last, since entries are
 * appended in non-decreasing timestamp order) entry, so "newest exceeds the threshold" implies
 * every earlier entry in the same file does too. Never partially rewrites a segment: a file is
 * either left fully intact or deleted in full. Operates only on already-rotated, frozen
 * segments -- never touches the live file at `filePath` itself (that's rotateIfExpired()'s job).
 * A segment with zero parseable entries is never deleted (its age cannot be proven).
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
  } catch {
    return result; // directory not readable -- nothing more to do
  }
  const segmentPattern = new RegExp(`^${escapeRegExp(base)}\\..+\\.rotated\\.jsonl$`);
  for (const name of dirEntries.sort()) {
    if (!segmentPattern.test(name)) continue;
    const segmentPath = path.join(dir, name);
    const entries = readEntriesSync(segmentPath);
    if (entries.length === 0) {
      // Matches read()'s / _readTail()'s / rotateIfExpired()'s own established warn-on-skip
      // convention in this file family: without this warning, "nothing to prune yet" is
      // indistinguishable from "every line in this segment is unparseable, age unproven".
      const stats = fs.statSync(segmentPath, { throwIfNoEntry: false });
      if (stats && stats.size > 0) {
        console.warn(
          `[SHIELD] pruneExpiredSegments: segment "${segmentPath}" has zero parseable entries -- ` +
          `retention cannot determine its age, it will not be pruned`
        );
      }
      continue; // unproven age -- never delete blindly
    }
    const newest = entries[entries.length - 1]!;
    if (shouldDeleteSegment(newest.timestamp, maxAgeMs, now)) {
      fs.unlinkSync(segmentPath);
      result.segmentsDeleted.push(segmentPath);
    }
  }
  return result;
}
