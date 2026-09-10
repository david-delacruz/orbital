import { describe, test, expect } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { jsonTool, errorJsonTool } from './test-helpers.js';

describe('dispatchAndParse (network orbit)', () => {
  test('dispatches the named tool and returns the parsed JSON when the tool call succeeds', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_network_policies', { networkPolicies: [{ name: 'allow-all' }] }, calls),
    ]);

    const result = await dispatchAndParse<{ networkPolicies: Array<{ name: string }> }>(registry, 'list_network_policies', {
      namespace: 'orbital-evals',
    });

    expect(calls).toEqual(['list_network_policies']);
    expect(result).toEqual({ networkPolicies: [{ name: 'allow-all' }] });
  });

  test('throws a clear, attributable error — instead of returning the error object as if it were real data — when the tool returns the shared {error:"k8s-api-error",...} shape', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      errorJsonTool('list_network_policies', 'namespaces "orbital-evals" is forbidden: User cannot list resource', calls),
    ]);

    await expect(dispatchAndParse(registry, 'list_network_policies', { namespace: 'orbital-evals' })).rejects.toThrow(
      'list_network_policies failed: namespaces "orbital-evals" is forbidden: User cannot list resource',
    );
    expect(calls).toEqual(['list_network_policies']);
  });

  test('throws a clear, attributable error when the registry itself has no tool by that name (dispatch returns a non-JSON "[error: unknown tool ...]" string)', async () => {
    const registry = new ToolRegistry([]);

    await expect(dispatchAndParse(registry, 'list_network_policies', { namespace: 'orbital-evals' })).rejects.toThrow(
      /list_network_policies failed/,
    );
  });
});
