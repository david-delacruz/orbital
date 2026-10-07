import { describe, expect, test, vi } from 'vitest';
import type { ToolRegistry } from '@orbital/core';
import { TickSummarySchema, kubeDeniedCause } from '@orbital/core';
import { buildTickSummary, countingRegistry, tallyToolOutput, type ResourceTally } from './tick-summary.js';

describe('tallyToolOutput', () => {
  test('counts the items a list tool returned and keeps the largest list seen', () => {
    const tally: ResourceTally = {};
    tallyToolOutput(tally, 'list_pods', '{"pods":[{},{},{}]}');
    tallyToolOutput(tally, 'list_pods', '{"pods":[{},{}]}');
    expect(tally).toEqual({ pods: 3 });
  });

  test('cluster-scoped list tools map to their own resource keys', () => {
    const tally: ResourceTally = {};
    tallyToolOutput(tally, 'list_cluster_role_bindings', '{"clusterRoleBindings":[{}]}');
    tallyToolOutput(tally, 'list_network_policies', '{"networkPolicies":[{},{}]}');
    expect(tally).toEqual({ clusterrolebindings: 1, networkpolicies: 2 });
  });

  test.each([
    ['read_pod_logs', '{"logs":"x"}'],
    ['list_pods', '{"error":"k8s-api-error","message":"boom"}'],
    ['list_pods', 'not json'],
    ['list_pods', '{"pods":"not-an-array"}'],
    ['list_unknown', '{"pods":[{}]}'],
  ])('ignores %s output %s', (tool, out) => {
    const tally: ResourceTally = {};
    tallyToolOutput(tally, tool, out);
    expect(tally).toEqual({});
  });
});

describe('countingRegistry', () => {
  test('returns exactly the inner output, forwards one dispatch with the same args, and tallies', async () => {
    const dispatch = vi.fn(async () => '{"services":[{},{}]}');
    const toSpecs = vi.fn(() => []);
    const inner = { dispatch, toSpecs } as unknown as ToolRegistry;
    const tally: ResourceTally = {};
    const wrapped = countingRegistry(inner, tally);
    const input = { namespace: 'x' };
    expect(await wrapped.dispatch('list_services', input)).toBe('{"services":[{},{}]}');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith('list_services', input);
    expect(tally).toEqual({ services: 2 });
    expect(wrapped.toSpecs()).toEqual([]);
    expect(toSpecs).toHaveBeenCalledTimes(1);
  });
});

describe('buildTickSummary', () => {
  const base = {
    orbit: 'workloads' as const,
    startedAt: '2026-10-08T10:00:00.000Z',
    finishedAt: '2026-10-08T10:00:20.000Z',
    namespace: 'firstrun-apps',
    kinds: 4,
    capSkipped: 0,
    findings: 1,
    kubeApi: 'ok' as const,
    dailyCapReached: false,
    tally: { pods: 3 } as ResourceTally,
  };

  test('attempted = kinds - capSkipped; completed = attempted - failed', () => {
    const s = buildTickSummary({
      ...base, capSkipped: 1,
      failed: [{ kind: 'a', reason: 'error', cause: kubeDeniedCause('list_pods') }],
    });
    expect(s).toMatchObject({ kinds: 4, attempted: 3, completed: 2, findings: 1 });
    expect(s.failed).toEqual([{ kind: 'a', reason: 'error', cause: 'the Kubernetes API denied list pods (RBAC)' }]);
    expect(s.resourcesRead).toEqual({ pods: 3 });
  });

  test('a fully cap-skipped tick has attempted 0 and no failures', () => {
    const s = buildTickSummary({ ...base, capSkipped: 4, dailyCapReached: true, failed: [], findings: 0 });
    expect(s).toMatchObject({ attempted: 0, completed: 0, dailyCapReached: true, failed: [] });
  });

  test('output passes the strict schema; free-text causes are refused', () => {
    const ok = buildTickSummary({ ...base, failed: [] });
    expect(() => TickSummarySchema.parse(ok)).not.toThrow();
    expect(() => buildTickSummary({ ...base, failed: [{ kind: 'a', reason: 'error', cause: 'free text' }] })).toThrow();
  });
});
