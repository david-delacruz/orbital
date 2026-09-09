import { describe, test, expect } from 'vitest';
import { CheckedSchema } from './checked.js';

describe('CheckedSchema', () => {
  test('parses a reassuring checked item', () => {
    const valid = { claim: 'Image signature verified.', reason: 'Cosign signature valid.', reassuring: true };
    expect(CheckedSchema.parse(valid)).toEqual(valid);
  });

  test('parses an inconclusive (non-reassuring) checked item', () => {
    const valid = { claim: 'Domain not on threat lists.', reason: 'Absence is not reassuring.', reassuring: false };
    expect(CheckedSchema.parse(valid)).toEqual(valid);
  });

  test('rejects a non-boolean reassuring field', () => {
    const invalid = { claim: 'c', reason: 'r', reassuring: 'yes' };
    expect(() => CheckedSchema.parse(invalid)).toThrow();
  });
});
