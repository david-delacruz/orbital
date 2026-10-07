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

  test('finds the real cause inside a wrapper error (the shape the orchestrator actually throws)', () => {
    // LocalModelUnavailableError wraps the provider's BadRequestError in `.cause`; the top-level
    // message only says the endpoint is unavailable.
    const billing = Object.assign(new Error('400 litellm.BadRequestError: Your credit balance is too low to access the Anthropic API.'), {
      error: { message: 'Your credit balance is too low' },
    });
    const wrapper = Object.assign(new Error('Local model endpoint unavailable: claude-haiku-4-5'), { cause: billing });
    expect(classifyFailure(wrapper)).toBe('the model provider account is out of credit (billing)');
  });

  test('a wrapper with no recognisable cause is still reported as an unreachable endpoint', () => {
    expect(classifyFailure(new Error('Local model endpoint unavailable: claude-haiku-4-5'))).toBe('the model endpoint is unreachable');
  });

  test('a cyclic cause chain terminates', () => {
    const a: Error & { cause?: unknown } = new Error('a');
    const b: Error & { cause?: unknown } = new Error('b', { cause: a });
    a.cause = b;
    expect(classifyFailure(a)).toBeUndefined();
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

describe('classifyFailure: SaaS provider causes', () => {
  test('names a missing model key with a fixed sentence', () => {
    const err = Object.assign(new Error('model API key not configured'), { name: 'ModelNotConfiguredError' });
    expect(classifyFailure(err)).toBe('no model API key is configured (set models.byo.existingSecret or models.byo.apiKey)');
  });
  test.each([['Request timed out.'], ['Connection error.']])('classifies Anthropic SDK transport error %s as unreachable when cause is fetch failed', (msg) => {
    const err = Object.assign(new Error(msg), { cause: new Error('fetch failed') });
    expect(classifyFailure(err)).toBe('the model endpoint is unreachable');
  });
  test('classifies a bare SDK timeout as unreachable', () => {
    expect(classifyFailure(new Error('Request timed out.'))).toBe('the model endpoint is unreachable');
  });
});
