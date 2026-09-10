import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JsonlAuditStore } from './jsonl-store';
import { pruneExpiredSegments, shouldDeleteSegment } from './retention';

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
});
