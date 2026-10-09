import { describe, test, expect } from 'vitest';
import { FAILURE_CAUSE, kubeDeniedCause, ModelOutputTruncatedError, ModelOutputEmptyError, ModelOutputNotJsonError, ModelOutputWrongShapeError } from '@orbital/core';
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

  test('a truncated model reply gets its own readable cause, even inside the local-tier wrapper', () => {
    const truncated = new ModelOutputTruncatedError();
    expect(classifyFailure(truncated)).toBe('the model output was cut off at max_tokens');
    const wrapper = Object.assign(new Error('Local model endpoint unavailable: m'), { cause: truncated });
    expect(classifyFailure(wrapper)).toBe('the model output was cut off at max_tokens');
  });

  test('an empty or non-JSON model reply gets a readable cause, not an opaque SyntaxError or ZodError', () => {
    expect(classifyFailure(new ModelOutputEmptyError())).toBe(FAILURE_CAUSE.modelOutputEmpty);
    expect(classifyFailure(new ModelOutputNotJsonError(120))).toBe(FAILURE_CAUSE.modelOutputNotJson);
    expect(classifyFailure(new ModelOutputWrongShapeError(['summary:invalid_type']))).toBe(FAILURE_CAUSE.modelOutputWrongShape);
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

describe('classifyFailure: Kubernetes tool failures are not model failures', () => {
  const TOOLS = [
    'list_pods', 'list_deployments', 'list_events', 'read_pod_logs', 'list_role_bindings',
    'list_cluster_role_bindings', 'list_roles', 'list_cluster_roles', 'list_network_policies', 'list_services',
  ];

  test.each(TOOLS)('%s: an RBAC 403 is the RBAC cause, never "model provider rejected the credentials"', (tool) => {
    const err = new Error(`${tool} failed: HTTP-Code: 403\nMessage: Forbidden\nBody: {"message":"pods is forbidden"}`);
    const cause = classifyFailure(err);
    expect(cause).toBe(kubeDeniedCause(tool));
    expect(cause).not.toBe(FAILURE_CAUSE.modelCredentials);
  });

  test('PP7 sentence for list_pods', () => {
    expect(classifyFailure(new Error('list_pods failed: HTTP-Code: 403\nMessage: Forbidden')))
      .toBe('the Kubernetes API denied list pods (RBAC)');
  });

  test('a 401 from the Kubernetes API is the service account token cause', () => {
    expect(classifyFailure(new Error('list_pods failed: HTTP-Code: 401\nMessage: Unauthorized')))
      .toBe(FAILURE_CAUSE.kubeUnauthorized);
  });

  test.each([
    'list_pods failed: fetch failed',
    'list_pods failed: connect ECONNREFUSED 10.96.0.1:443',
    'list_pods failed: ETIMEDOUT',
  ])('%s is the Kubernetes-unreachable cause', (message) => {
    expect(classifyFailure(new Error(message))).toBe(FAILURE_CAUSE.kubeUnreachable);
  });

  test('any other Kubernetes read failure is the generic read-failed cause', () => {
    expect(classifyFailure(new Error('list_pods failed: HTTP-Code: 500\nMessage: boom'))).toBe(FAILURE_CAUSE.kubeReadFailed);
  });

  test('an unknown tool name falls through to the model rules (E10)', () => {
    expect(classifyFailure(new Error('list_bogus failed: HTTP-Code: 403'))).toBe(FAILURE_CAUSE.modelCredentials);
  });

  test('a missing model key wins over a wrapped Kubernetes 403 (precedence)', () => {
    const inner = new Error('list_pods failed: HTTP-Code: 403\nMessage: Forbidden');
    const err = Object.assign(new Error('model API key not configured'), { name: 'ModelNotConfiguredError', cause: inner });
    expect(classifyFailure(err)).toBe(FAILURE_CAUSE.noModelKey);
  });

  test('never echoes Kubernetes text', () => {
    const err = new Error('list_pods failed: HTTP-Code: 403\nMessage: User "system:serviceaccount:secret-ns:x" cannot list');
    expect(classifyFailure(err)).not.toMatch(/secret-ns/);
  });
});
