import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JsonlAuditStore } from './jsonl-store';
import { pruneExpiredSegments, shouldDeleteSegment } from './retention';

// Re-export 'fs' through a plain spread object so vi.spyOn can redefine individual methods
// (e.g. unlinkSync, readdirSync, readFileSync) for the failure-injection tests below. Node's ESM
// builtin module namespace object is non-configurable, so `vi.spyOn(fs, 'unlinkSync')` fails with
// "Cannot redefine property" without this. Mirrors index.spec.ts's identical setup.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual };
});

const DAY_MS = 1000 * 60 * 60 * 24;

function tmpFile(): string {
  return path.join(os.tmpdir(), `orbital-retention-test-${Date.now()}-${Math.random()}.jsonl`);
}
function makeInput(timestamp: string) {
  return { timestamp, actor: 'test', tool: 'test.tool', args: {}, decision: 'log' as const };
}

describe('shouldDeleteSegment (pure)', () => {
  test('true when the newest entry timestamp exceeds maxAgeMs', () => {
    const now = Date.now();
    expect(shouldDeleteSegment(new Date(now - 100 * DAY_MS).toISOString(), 90 * DAY_MS, now)).toBe(true);
  });
  test('false when the newest entry timestamp is within maxAgeMs', () => {
    const now = Date.now();
    expect(shouldDeleteSegment(new Date(now - 10 * DAY_MS).toISOString(), 90 * DAY_MS, now)).toBe(false);
  });
  test('false when maxAgeMs<=0 (retention disabled)', () => {
    expect(shouldDeleteSegment(new Date(0).toISOString(), 0, Date.now())).toBe(false);
  });
});

describe('pruneExpiredSegments', () => {
  let filePath: string;
  const segmentPaths: string[] = [];

  beforeEach(() => { filePath = tmpFile(); });
  afterEach(() => {
    fs.rmSync(filePath, { force: true });
    for (const p of segmentPaths.splice(0)) fs.rmSync(p, { force: true });
  });

  test('deletes a segment whose newest entry is older than maxAgeMs, leaves a fresh one untouched', async () => {
    const now = Date.now();
    const oldSegment = `${filePath}.old.rotated.jsonl`;
    const freshSegment = `${filePath}.fresh.rotated.jsonl`;
    fs.writeFileSync(oldSegment, JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(now - 100 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n');
    fs.writeFileSync(freshSegment, JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(now - 10 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n');
    segmentPaths.push(oldSegment, freshSegment);

    const result = pruneExpiredSegments(filePath, 90 * DAY_MS, now);
    expect(result.segmentsDeleted).toEqual([oldSegment]);
    expect(fs.existsSync(oldSegment)).toBe(false);
    expect(fs.existsSync(freshSegment)).toBe(true);
  });

  test('never deletes a segment with zero parseable entries (unproven age)', () => {
    const corrupt = `${filePath}.corrupt.rotated.jsonl`;
    fs.writeFileSync(corrupt, 'not valid json\n');
    segmentPaths.push(corrupt);
    const result = pruneExpiredSegments(filePath, 1, Date.now());
    expect(result.segmentsDeleted).toEqual([]);
    expect(fs.existsSync(corrupt)).toBe(true);
  });

  test('no-op when maxAgeMs<=0', () => {
    const seg = `${filePath}.x.rotated.jsonl`;
    fs.writeFileSync(seg, JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(0).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n');
    segmentPaths.push(seg);
    expect(pruneExpiredSegments(filePath, 0, Date.now()).segmentsDeleted).toEqual([]);
  });

  test('end-to-end: rotateIfExpired() then pruneExpiredSegments() together remove genuinely expired data', async () => {
    const store = new JsonlAuditStore(filePath);
    const veryOld = new Date(Date.now() - 200 * DAY_MS).toISOString();
    await store.append(makeInput(veryOld));
    const rotateResult = await store.rotateIfExpired(90 * DAY_MS);
    expect(rotateResult.rotated).toBe(true);
    segmentPaths.push(rotateResult.rotatedTo!);

    const pruneResult = pruneExpiredSegments(filePath, 90 * DAY_MS);
    expect(pruneResult.segmentsDeleted).toEqual([rotateResult.rotatedTo]);
    expect(fs.existsSync(rotateResult.rotatedTo!)).toBe(false);
  });

  test('decides deletion using the TRUE newest entry timestamp, not the positionally-last line', () => {
    // Simulates the same out-of-position race documented for rotateIfExpired(): the
    // positionally-LAST line here is actually the OLDER entry; the true newest is positionally
    // FIRST. A position-based "last entry is newest" check would treat this segment as
    // expired-by-its-last-entry (100 days old) and delete it, even though its true newest entry
    // is only 10 days old and must be preserved.
    const now = Date.now();
    const seg = `${filePath}.outoforder.rotated.jsonl`;
    const trueNewest = new Date(now - 10 * DAY_MS).toISOString(); // recent -- must NOT be deleted
    const positionallyLast = new Date(now - 100 * DAY_MS).toISOString(); // old, but written last
    fs.writeFileSync(
      seg,
      JSON.stringify({ seq: 1, hash: 'h1', prevHash: 'p', timestamp: trueNewest, actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n' +
      JSON.stringify({ seq: 2, hash: 'h2', prevHash: 'h1', timestamp: positionallyLast, actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n'
    );
    segmentPaths.push(seg);

    const result = pruneExpiredSegments(filePath, 90 * DAY_MS, now);
    expect(result.segmentsDeleted).toEqual([]);
    expect(fs.existsSync(seg)).toBe(true);
  });

  test('never deletes a segment with a corrupt line PLUS an old valid entry (partial corruption, unproven age) — and warns', () => {
    const now = Date.now();
    const seg = `${filePath}.partial-corrupt.rotated.jsonl`;
    const oldValid = JSON.stringify({ seq: 2, hash: 'h', prevHash: 'p', timestamp: new Date(now - 100 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' });
    fs.writeFileSync(seg, 'not valid json\n' + oldValid + '\n');
    segmentPaths.push(seg);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = pruneExpiredSegments(filePath, 90 * DAY_MS, now);
      expect(result.segmentsDeleted).toEqual([]);
      expect(fs.existsSync(seg)).toBe(true);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('fs.unlinkSync failure on one segment does not abort the sweep — other expired segments are still deleted', () => {
    const now = Date.now();
    const failingSeg = `${filePath}.fails.rotated.jsonl`;
    const okSeg = `${filePath}.ok.rotated.jsonl`;
    const entry = JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(now - 100 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n';
    fs.writeFileSync(failingSeg, entry);
    fs.writeFileSync(okSeg, entry);
    segmentPaths.push(failingSeg, okSeg);

    const originalUnlinkSync = fs.unlinkSync;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unlinkSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation((p: fs.PathLike) => {
      if (p === failingSeg) throw new Error('EACCES: permission denied');
      return originalUnlinkSync(p);
    });
    try {
      const result = pruneExpiredSegments(filePath, 90 * DAY_MS, now);
      expect(result.segmentsDeleted).toEqual([okSeg]);
      expect(fs.existsSync(failingSeg)).toBe(true); // failed deletion left in place, not lost
      expect(fs.existsSync(okSeg)).toBe(false);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      unlinkSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  test('fs.readdirSync failure (non-ENOENT) is warned, not silently swallowed', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const readdirSpy = vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    try {
      const result = pruneExpiredSegments(filePath, 90 * DAY_MS, Date.now());
      expect(result.segmentsDeleted).toEqual([]);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      readdirSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  test('fs.readdirSync ENOENT (directory does not exist yet) is benign — no warning', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const readdirSpy = vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
      throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
    });
    try {
      const result = pruneExpiredSegments(filePath, 90 * DAY_MS, Date.now());
      expect(result.segmentsDeleted).toEqual([]);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      readdirSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  test('never throws on a segment with one valid old entry plus one entry whose timestamp is valid JSON but not a valid date (NaN-poisoned) — treated as partial corruption, not deleted', () => {
    const now = Date.now();
    const seg = `${filePath}.nan-timestamp.rotated.jsonl`;
    const oldValid = JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(now - 100 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' });
    const badTimestamp = JSON.stringify({ seq: 2, hash: 'h2', prevHash: 'h', timestamp: 'garbage', actor: 'a', tool: 't', args: {}, decision: 'log' });
    fs.writeFileSync(seg, oldValid + '\n' + badTimestamp + '\n');
    segmentPaths.push(seg);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => pruneExpiredSegments(filePath, 90 * DAY_MS, now)).not.toThrow();
      const result = pruneExpiredSegments(filePath, 90 * DAY_MS, now);
      expect(result.segmentsDeleted).toEqual([]);
      expect(fs.existsSync(seg)).toBe(true);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('fs.readFileSync failure (non-ENOENT) on one segment is warned and skipped, not thrown — sweep continues to other segments', () => {
    const now = Date.now();
    const unreadableSeg = `${filePath}.unreadable.rotated.jsonl`;
    const okSeg = `${filePath}.ok2.rotated.jsonl`;
    const oldEntry = JSON.stringify({ seq: 1, hash: 'h', prevHash: 'p', timestamp: new Date(now - 100 * DAY_MS).toISOString(), actor: 'a', tool: 't', args: {}, decision: 'log' }) + '\n';
    fs.writeFileSync(unreadableSeg, oldEntry);
    fs.writeFileSync(okSeg, oldEntry);
    segmentPaths.push(unreadableSeg, okSeg);

    const originalReadFileSync = fs.readFileSync;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const readFileSpy = vi.spyOn(fs, 'readFileSync').mockImplementation(((
      p: fs.PathOrFileDescriptor,
      opts?: unknown
    ) => {
      if (p === unreadableSeg) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return (originalReadFileSync as (...args: unknown[]) => string)(p, opts);
    }) as typeof fs.readFileSync);
    try {
      const result = pruneExpiredSegments(filePath, 90 * DAY_MS, now);
      expect(result.segmentsDeleted).toEqual([okSeg]);
      expect(fs.existsSync(unreadableSeg)).toBe(true); // unproven age -- not thrown, not deleted
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      readFileSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
