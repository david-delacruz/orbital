import { describe, test, expect } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { jsonTool, errorJsonTool } from './test-helpers.js';

describe('dispatchAndParse (identity orbit)', () => {
  test('dispatches the named tool and returns the parsed JSON when the tool call succeeds', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', { roleBindings: [{ name: 'rb1' }] }, calls),
    ]);

    const result = await dispatchAndParse<{ roleBindings: Array<{ name: string }> }>(registry, 'list_role_bindings', {
      namespace: 'orbital-evals',
    });

    expect(calls).toEqual(['list_role_bindings']);
    expect(result).toEqual({ roleBindings: [{ name: 'rb1' }] });
  });

  test('throws a clear, attributable error — instead of returning the error object as if it were real data — when the tool returns the shared {error:"k8s-api-error",...} shape', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      errorJsonTool('list_role_bindings', 'namespaces "orbital-evals" is forbidden: User cannot list resource', calls),
    ]);

    await expect(dispatchAndParse(registry, 'list_role_bindings', { namespace: 'orbital-evals' })).rejects.toThrow(
      'list_role_bindings failed: namespaces "orbital-evals" is forbidden: User cannot list resource',
    );
    expect(calls).toEqual(['list_role_bindings']);
  });

  test('throws a clear, attributable error when the registry itself has no tool by that name (dispatch returns a non-JSON "[error: unknown tool ...]" string)', async () => {
    const registry = new ToolRegistry([]);

    await expect(dispatchAndParse(registry, 'list_role_bindings', { namespace: 'orbital-evals' })).rejects.toThrow(
      /list_role_bindings failed/,
    );
  });
});
