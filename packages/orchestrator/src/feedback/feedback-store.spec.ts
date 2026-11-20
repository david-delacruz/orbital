import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FEEDBACK_MAX_ENTRIES, FeedbackStore } from './feedback-store.js';

const dirs: string[] = [];
function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-feedback-'));
  dirs.push(dir);
  return path.join(dir, 'feedback.jsonl');
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function clock(start = Date.parse('2026-11-20T00:00:00.000Z')) {
  let t = start;
  return () => new Date((t += 1000));
}

describe('FeedbackStore', () => {
  it('appends JSONL entries with a timestamp and reads them back after a restart', () => {
    const file = tmpFile();
    const a = new FeedbackStore({ path: file, now: clock() });
    a.append({ verdictId: 'v1', rating: 'useful' });
    a.append({ verdictId: 'v2', rating: 'wrong', note: 'it is a cron job' });
    const b = new FeedbackStore({ path: file });
    expect(b.readAll().map((e) => [e.verdictId, e.rating, e.note])).toEqual([['v1', 'useful', undefined], ['v2', 'wrong', 'it is a cron job']]);
    expect(b.readAll()[0]!.at).toBe('2026-11-20T00:00:01.000Z');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('latest() keeps the newest rating per verdict', () => {
    const s = new FeedbackStore({ path: tmpFile(), now: clock() });
    s.append({ verdictId: 'v1', rating: 'useful' });
    s.append({ verdictId: 'v1', rating: 'not-useful' });
    expect(s.latest().map((e) => e.rating)).toEqual(['not-useful']);
  });

  it('a missing file is empty and a torn or foreign line is skipped', () => {
    const file = tmpFile();
    expect(new FeedbackStore({ path: file }).readAll()).toEqual([]);
    fs.writeFileSync(file, '{"verdictId":"v1","rating":"useful","at":"2026-11-20T00:00:00.000Z"}\n{"verdictId":"v2","rat\n{"x":1}\n');
    expect(new FeedbackStore({ path: file }).readAll().map((e) => e.verdictId)).toEqual(['v1']);
  });

  it('refuses input the schema does not allow', () => {
    const s = new FeedbackStore();
    expect(() => s.append({ verdictId: 'v1', rating: 'meh' as never })).toThrow();
    expect(s.readAll()).toEqual([]);
  });

  it('keeps at most FEEDBACK_MAX_ENTRIES, dropping the oldest', () => {
    const file = tmpFile();
    const lines = Array.from({ length: FEEDBACK_MAX_ENTRIES }, (_, i) =>
      JSON.stringify({ verdictId: `v${i}`, rating: 'useful', at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() }));
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const s = new FeedbackStore({ path: file, now: () => new Date('2027-01-01T00:00:00.000Z') });
    s.append({ verdictId: 'newest', rating: 'wrong' });
    const all = s.readAll();
    expect(all).toHaveLength(FEEDBACK_MAX_ENTRIES);
    expect(all[0]!.verdictId).toBe('v1');
    expect(all.at(-1)!.verdictId).toBe('newest');
  });

  it('works in memory without a path', () => {
    const s = new FeedbackStore({ now: clock() });
    s.append({ verdictId: 'v1', rating: 'useful' });
    expect(s.latest()).toHaveLength(1);
  });
});
