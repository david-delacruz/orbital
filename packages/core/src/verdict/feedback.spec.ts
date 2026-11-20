import { describe, expect, it } from 'vitest';
import { FEEDBACK_NOTE_MAX, FeedbackEntrySchema, FeedbackInputSchema, latestFeedback } from './feedback.js';

describe('FeedbackInputSchema', () => {
  it('accepts a rating with and without a note', () => {
    expect(FeedbackInputSchema.parse({ verdictId: 'v-1', rating: 'useful' })).toEqual({ verdictId: 'v-1', rating: 'useful' });
    expect(FeedbackInputSchema.parse({ verdictId: 'v-1', rating: 'wrong', note: 'not a crash loop' }).note).toBe('not a crash loop');
  });

  it('refuses unknown ratings, extra fields, long notes and ids that are not ours', () => {
    expect(FeedbackInputSchema.safeParse({ verdictId: 'v-1', rating: 'meh' }).success).toBe(false);
    expect(FeedbackInputSchema.safeParse({ verdictId: 'v-1', rating: 'useful', extra: 1 }).success).toBe(false);
    expect(FeedbackInputSchema.safeParse({ verdictId: 'v-1', rating: 'useful', note: 'x'.repeat(FEEDBACK_NOTE_MAX + 1) }).success).toBe(false);
    expect(FeedbackInputSchema.safeParse({ verdictId: '../etc/passwd', rating: 'useful' }).success).toBe(false);
    expect(FeedbackInputSchema.safeParse({ verdictId: '', rating: 'useful' }).success).toBe(false);
  });

  it('entries need a timestamp', () => {
    expect(FeedbackEntrySchema.safeParse({ verdictId: 'v-1', rating: 'useful' }).success).toBe(false);
    expect(FeedbackEntrySchema.safeParse({ verdictId: 'v-1', rating: 'useful', at: '2026-11-20T00:00:00.000Z' }).success).toBe(true);
  });
});

describe('latestFeedback', () => {
  it('keeps the newest entry per verdict, newest first', () => {
    const out = latestFeedback([
      { verdictId: 'a', rating: 'useful', at: '2026-11-20T01:00:00.000Z' },
      { verdictId: 'b', rating: 'wrong', at: '2026-11-20T02:00:00.000Z' },
      { verdictId: 'a', rating: 'not-useful', note: 'changed my mind', at: '2026-11-20T03:00:00.000Z' },
    ]);
    expect(out.map((e) => [e.verdictId, e.rating])).toEqual([['a', 'not-useful'], ['b', 'wrong']]);
  });
});
