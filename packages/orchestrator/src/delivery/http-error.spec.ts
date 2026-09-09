import { describe, test, expect } from 'vitest';
import { formatFetchError } from './http-error.js';

describe('formatFetchError', () => {
  test('includes the cause message when err.cause is an Error (e.g. undici fetch failures)', () => {
    const err = new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') });
    expect(formatFetchError(err)).toBe('fetch failed: ECONNREFUSED');
  });

  test('returns just the message when there is no cause', () => {
    const err = new Error('plain failure');
    expect(formatFetchError(err)).toBe('plain failure');
  });

  test('stringifies non-Error values', () => {
    expect(formatFetchError('boom')).toBe('boom');
  });
});
