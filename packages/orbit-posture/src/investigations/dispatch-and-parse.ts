import type { ToolRegistry } from '@orbital/core';

interface ToolErrorShape {
  error: string;
  tool: string;
  message: string;
}

function isToolError(value: unknown): value is ToolErrorShape {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)['error'] === 'k8s-api-error'
  );
}

/**
 * Dispatches `toolName` through `registry`, parses the resulting JSON string, and throws a
 * clear, attributable error (`"<toolName> failed: <message>"`) instead of returning the raw
 * result when:
 *  - the tool returned the shared `{error:'k8s-api-error', tool, message}` shape every
 *    handler in packages/orbit-posture/src/tools/*.ts's `toolError()` produces on a K8s API
 *    failure, or
 *  - the dispatched string is not valid JSON at all (e.g. `ToolRegistry.dispatch()`'s own
 *    `[error: unknown tool "<name>"]` string for an unregistered tool name).
 *
 * Mirrors orbit-identity's/orbit-workloads'/orbit-network's own dispatch-and-parse.ts
 * (Durable Decision 3: duplicated, not moved to core).
 */
export async function dispatchAndParse<T = unknown>(
  registry: ToolRegistry,
  toolName: string,
  args: unknown,
): Promise<T> {
  const raw = await registry.dispatch(toolName, args);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${toolName} failed: tool returned non-JSON output: ${raw}`);
  }
  if (isToolError(parsed)) {
    throw new Error(`${toolName} failed: ${parsed.message}`);
  }
  return parsed as T;
}
