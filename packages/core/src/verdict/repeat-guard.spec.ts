import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { JsonlAuditStore } from '../audit-log/jsonl-store.js';
import { appendVerdictUnlessRepeat, RepeatIndex } from './repeat-guard.js';
import type { Verdict } from './verdict.js';

let file: string;
beforeEach(() => { file = path.join(os.tmpdir(), `orbital-repeat-${Math.random().toString(36).slice(2)}.jsonl`); });
afterEach(() => { for (const f of [file, `${file}.lock`]) if (fs.existsSync(f)) fs.unlinkSync(f); });

const H = 60 * 60 * 1000;
function v(id: string, at: number, over: Partial<Verdict> = {}): Verdict {
  return {
    id, severity: 'HIGH', confidence: 1, confidenceRationale: 'r', status: 'Open',
    issuedAt: new Date(at).toISOString(), title: id, whatHappened: 'w', timeline: [], evidence: [], checked: [],
    recommendation: { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
    fingerprint: 'fp-a', ...over,
  };
}
async function count(store: JsonlAuditStore): Promise<number> {
  let n = 0;
  for await (const _ of store.read()) n++;
  return n;
}

describe('appendVerdictUnlessRepeat', () => {
  const T0 = Date.parse('2026-10-13T00:00:00Z');

  test('same finding at the same severity inside the window writes nothing and returns the earlier verdict', async () => {
    const store = new JsonlAuditStore(file);
    let now = T0;
    const idx = new RepeatIndex(24 * H, () => now);
    const first = await appendVerdictUnlessRepeat(store, v('A', T0), idx);
    now = T0 + 3 * H;
    const second = await appendVerdictUnlessRepeat(store, v('B', now), idx);
    expect(first.id).toBe('A');
    expect(second.id).toBe('A');
    expect(await count(store)).toBe(1);
  });

  test('a higher severity, a different finding, a different cluster, or a quiet day all write', async () => {
    const store = new JsonlAuditStore(file);
    let now = T0;
    const idx = new RepeatIndex(24 * H, () => now);
    await appendVerdictUnlessRepeat(store, v('A', T0), idx);
    now = T0 + H;
    expect((await appendVerdictUnlessRepeat(store, v('B', now, { severity: 'CRITICAL' }), idx)).id).toBe('B');
    expect((await appendVerdictUnlessRepeat(store, v('C', now, { fingerprint: 'fp-b' }), idx)).id).toBe('C');
    expect((await appendVerdictUnlessRepeat(store, v('D', now, { cluster: 'other' }), idx)).id).toBe('D');
    now = T0 + 26 * H;
    expect((await appendVerdictUnlessRepeat(store, v('E', now, { severity: 'CRITICAL' }), idx)).id).toBe('E');
    expect(await count(store)).toBe(5);
  });

  test('a severity that flips below the window peak is still a repeat (MEDIUM, HIGH, MEDIUM, HIGH)', async () => {
    const store = new JsonlAuditStore(file);
    let now = T0;
    const idx = new RepeatIndex(24 * H, () => now);
    await appendVerdictUnlessRepeat(store, v('A', now, { severity: 'MEDIUM' }), idx);
    now += 2 * H;
    expect((await appendVerdictUnlessRepeat(store, v('B', now, { severity: 'HIGH' }), idx)).id).toBe('B');
    for (const [id, severity] of [['C', 'MEDIUM'], ['D', 'HIGH'], ['E', 'LOW'], ['F', 'HIGH']] as const) {
      now += 2 * H;
      expect((await appendVerdictUnlessRepeat(store, v(id, now, { severity }), idx)).id).toBe('B');
    }
    expect(await count(store)).toBe(2);
  });

  test('once the peak leaves the window, the finding is reported again at its current severity', async () => {
    const store = new JsonlAuditStore(file);
    let now = T0;
    const idx = new RepeatIndex(24 * H, () => now);
    await appendVerdictUnlessRepeat(store, v('A', now, { severity: 'HIGH' }), idx);
    now += 25 * H;
    expect((await appendVerdictUnlessRepeat(store, v('B', now, { severity: 'MEDIUM' }), idx)).id).toBe('B');
    now += 2 * H;
    expect((await appendVerdictUnlessRepeat(store, v('C', now, { severity: 'MEDIUM' }), idx)).id).toBe('B');
    expect(await count(store)).toBe(2);
  });

  test('a verdict without a fingerprint is always written', async () => {
    const store = new JsonlAuditStore(file);
    const idx = new RepeatIndex(24 * H, () => T0);
    await appendVerdictUnlessRepeat(store, v('A', T0, { fingerprint: undefined }), idx);
    await appendVerdictUnlessRepeat(store, v('B', T0 + H, { fingerprint: undefined }), idx);
    expect(await count(store)).toBe(2);
  });

  test('a restart seeds from the log, so the first rescan is still a repeat', async () => {
    const store = new JsonlAuditStore(file);
    await appendVerdictUnlessRepeat(store, v('A', T0), new RepeatIndex(24 * H, () => T0));
    const restarted = new RepeatIndex(24 * H, () => T0 + H);
    const again = await appendVerdictUnlessRepeat(store, v('B', T0 + H), restarted);
    expect(again.id).toBe('A');
    expect(await count(store)).toBe(1);
  });

  test('without an index it always appends; a verdict without a fingerprint is never a repeat', async () => {
    const store = new JsonlAuditStore(file);
    await appendVerdictUnlessRepeat(store, v('A', T0));
    await appendVerdictUnlessRepeat(store, v('B', T0));
    const idx = new RepeatIndex(24 * H, () => T0);
    await appendVerdictUnlessRepeat(store, v('C', T0, { fingerprint: undefined }), idx);
    await appendVerdictUnlessRepeat(store, v('D', T0, { fingerprint: undefined }), idx);
    expect(await count(store)).toBe(4);
  });
});
