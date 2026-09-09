import { describe, test, expect } from 'vitest';
import { formatRelativeTime } from './format-relative-time.js';

describe('formatRelativeTime', () => {
  test('returns "just now" for a timestamp less than 60 seconds old', () => {
    const now = new Date('2026-09-09T00:01:00.000Z').getTime();
    expect(formatRelativeTime('2026-09-09T00:00:30.000Z', now)).toBe('just now');
  });

  test('returns "N min ago" for a timestamp within the last hour', () => {
    const now = new Date('2026-09-09T00:06:00.000Z').getTime();
    expect(formatRelativeTime('2026-09-09T00:00:00.000Z', now)).toBe('6 min ago');
  });

  test('returns "N hr ago" for a timestamp within the last day', () => {
    const now = new Date('2026-09-09T03:00:00.000Z').getTime();
    expect(formatRelativeTime('2026-09-09T00:00:00.000Z', now)).toBe('3 hr ago');
  });

  test('returns "N day(s) ago" for a timestamp a day or more old', () => {
    const now = new Date('2026-09-11T00:00:00.000Z').getTime();
    expect(formatRelativeTime('2026-09-09T00:00:00.000Z', now)).toBe('2 days ago');
  });
});
