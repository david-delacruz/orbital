import { describe, test, expect } from 'vitest';
import { boundEvents, boundLogs } from './bound-prompt-data.js';

const ev = (i: number, type = 'Normal', extra: Record<string, unknown> = {}) => ({
  reason: `R${i}`, message: `message ${i}`, type, lastTimestamp: new Date(1_700_000_000_000 + i * 1000).toISOString(),
  involvedObject: { kind: 'Pod', name: `p${i}` }, ...extra,
});

describe('boundEvents', () => {
  test('input under the limits is returned untouched, with no marker', () => {
    const events = [ev(1), ev(2)];
    const out = boundEvents({ events });
    expect(out).toEqual({ events });
  });

  test('over the count limit it keeps the most recent N and says how many of how many', () => {
    const events = Array.from({ length: 50 }, (_, i) => ev(i));
    const out = boundEvents({ events }, { maxEvents: 10 }) as { events: Array<{ reason: string }>; truncated: string };
    expect(out.events).toHaveLength(10);
    expect(out.events.map((e) => e.reason)).toEqual(Array.from({ length: 10 }, (_, i) => `R${49 - i}`));
    expect(out.truncated).toBe('[truncated: kept 10 of 50 events]');
  });

  test('Warning events are kept before Normal ones, even when older', () => {
    const events = [ev(100), ev(99), ev(98), ev(1, 'Warning'), ev(2, 'Warning')];
    const out = boundEvents({ events }, { maxEvents: 3 }) as { events: Array<{ reason: string }> };
    expect(out.events.map((e) => e.reason)).toEqual(['R2', 'R1', 'R100']);
  });

  test('duplicates by reason, object and message collapse into one entry and count as dropped in the marker', () => {
    const events = Array.from({ length: 30 }, (_, i) => ev(5, 'Warning', { lastTimestamp: new Date(1_700_000_000_000 + i).toISOString() }));
    const out = boundEvents({ events }) as { events: unknown[]; truncated: string };
    expect(out.events).toHaveLength(1);
    expect(out.truncated).toBe('[truncated: kept 1 of 30 events]');
  });

  test('the total size is capped by characters', () => {
    const events = Array.from({ length: 100 }, (_, i) => ev(i, 'Normal', { message: 'x'.repeat(1000) }));
    const out = boundEvents({ events }, { maxEvents: 200, maxChars: 10_000 }) as { events: unknown[]; truncated: string };
    expect(JSON.stringify(out.events).length).toBeLessThanOrEqual(10_000);
    expect(out.events.length).toBeGreaterThan(0);
    expect(out.truncated).toMatch(/^\[truncated: kept \d+ of 100 events\]$/);
  });

  test('anything that is not an events list passes through unchanged', () => {
    expect(boundEvents({ nope: 1 })).toEqual({ nope: 1 });
  });
});

describe('boundLogs', () => {
  test('logs under the limit are untouched', () => {
    const logs = { a: 'one', b: 'two' };
    expect(boundLogs(logs, 1000)).toEqual(logs);
  });

  test('over the limit each log keeps its tail and carries a visible marker; the total stays within the cap', () => {
    const logs = { a: 'A'.repeat(5000) + 'END-A', b: 'B'.repeat(5000) + 'END-B' };
    const out = boundLogs(logs, 2000);
    expect(out.a.endsWith('END-A')).toBe(true);
    expect(out.b.endsWith('END-B')).toBe(true);
    expect(out.a).toMatch(/^\[truncated: kept last \d+ of 5005 chars\]\n/);
    expect(out.a.length + out.b.length).toBeLessThanOrEqual(2000 + 2 * 80);
  });
});
