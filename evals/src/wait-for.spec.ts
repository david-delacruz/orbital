import { describe, test, expect } from 'vitest';
import { waitFor } from './wait-for.js';

describe('waitFor', () => {
  test('retries an async predicate that resolves undefined twice before resolving a value', async () => {
    let calls = 0;
    const predicate = async (): Promise<string | undefined> => {
      calls += 1;
      if (calls < 3) return undefined;
      return 'ready';
    };

    const result = await waitFor(predicate, 2000, 10);

    expect(result).toBe('ready');
    expect(calls).toBeGreaterThanOrEqual(3);
  });
});
