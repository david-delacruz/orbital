import { describe, test, expect } from 'vitest';
import { classifyFailure } from './failure-cause.js';

describe('classifyFailure', () => {
  test('recognises an exhausted provider account, which is what silently blinded Orbital', () => {
    const err = Object.assign(new Error('400 litellm.BadRequestError: AnthropicException - Your credit balance is too low to access the Anthropic API.'), {});
    expect(classifyFailure(err)).toBe('the model provider account is out of credit (billing)');
  });

  test('reads the nested provider message too, since SDK errors keep it under error.message', () => {
    const err = Object.assign(new Error('400 status code'), { error: { message: 'Your credit balance is too low' } });
    expect(classifyFailure(err)).toBe('the model provider account is out of credit (billing)');
  });

  test.each([
    ['401 invalid x-api-key', 'the model provider rejected the credentials'],
    ['429 rate_limit_error: slow down', 'the model provider rate-limited the request'],
    ['connect ECONNREFUSED 10.43.0.9:4000', 'the model endpoint is unreachable'],
    ['fetch failed', 'the model endpoint is unreachable'],
  ])('classifies %s', (message, expected) => {
    expect(classifyFailure(new Error(message))).toBe(expected);
  });

  test('returns nothing for an unrecognised error rather than guessing', () => {
    expect(classifyFailure(new Error('Cannot read properties of undefined'))).toBeUndefined();
    expect(classifyFailure('weird')).toBeUndefined();
  });

  test('never echoes any of the provider text it matched on', () => {
    const err = new Error('connect ECONNREFUSED 10.43.0.9:4000 key=sk-secret-123');
    expect(classifyFailure(err)).not.toMatch(/10\.43|sk-secret/);
  });
});
