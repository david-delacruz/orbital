import { describe, test, expect } from 'vitest';
import {
  ALL_FAILURE_CAUSES, FAILURE_CAUSE, KUBE_TOOL_ACCESS, isKubeToolName, kubeDeniedCause,
} from './failure-causes.js';

describe('FAILURE_CAUSE', () => {
  test('the pre-existing causes stay byte-identical', () => {
    expect(FAILURE_CAUSE.noModelKey).toBe('no model API key is configured (set models.byo.existingSecret or models.byo.apiKey)');
    expect(FAILURE_CAUSE.modelBilling).toBe('the model provider account is out of credit (billing)');
    expect(FAILURE_CAUSE.modelCredentials).toBe('the model provider rejected the credentials');
    expect(FAILURE_CAUSE.modelRateLimited).toBe('the model provider rate-limited the request');
    expect(FAILURE_CAUSE.modelUnreachable).toBe('the model endpoint is unreachable');
    expect(FAILURE_CAUSE.modelOutputTruncated).toBe('the model output was cut off at max_tokens');
    expect(FAILURE_CAUSE.dailyCap).toBe('the daily spend cap was reached; investigations resume at 00:00 UTC');
  });
});

describe('kubeDeniedCause', () => {
  test.each(Object.entries(KUBE_TOOL_ACCESS))('%s names its verb and resource', (tool, access) => {
    expect(isKubeToolName(tool)).toBe(true);
    expect(kubeDeniedCause(tool)).toBe(`the Kubernetes API denied ${access} (RBAC)`);
  });

  test('list_pods reads as the plan states', () => {
    expect(kubeDeniedCause('list_pods')).toBe('the Kubernetes API denied list pods (RBAC)');
  });

  test('an unknown tool gets the generic sentence', () => {
    expect(kubeDeniedCause('nope')).toBe('the Kubernetes API denied a read (RBAC)');
    expect(isKubeToolName('nope')).toBe(false);
    expect(isKubeToolName('toString')).toBe(false);
  });
});

describe('ALL_FAILURE_CAUSES', () => {
  test('has 11 constants + 10 tool sentences + 1 generic, no duplicates', () => {
    expect(ALL_FAILURE_CAUSES).toHaveLength(23);
    expect(new Set(ALL_FAILURE_CAUSES).size).toBe(23);
  });

  test('no member contains a newline', () => {
    for (const c of ALL_FAILURE_CAUSES) expect(c).not.toContain('\n');
  });
});
