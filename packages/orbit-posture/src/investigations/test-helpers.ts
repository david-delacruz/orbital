import { vi } from 'vitest';
import type { AuditEntry, AuditEntryInput, AuditStore, ToolHandler } from '@orbital/core';
import type { ChatRequest, ChatResponse, LLMClient } from '@ai-craft/agent-llm';

/**
 * A fully-typed fake AuditStore for investigation specs — only `append` is exercised by any
 * investigation (per orbital/CLAUDE.md's hard rule), but the type is implemented completely
 * (no `as any`/`as unknown as` cast) so the mock stays honest about the real AuditStore shape.
 * `store.append` is a real `vi.fn()`, so `expect(store.append).toHaveBeenCalledTimes(n)`
 * assertions work directly against it. Mirrors orbit-identity's/orbit-network's/
 * orbit-workloads' own test-helpers.ts.
 */
export function fakeAuditStore(): AuditStore {
  return {
    append: vi.fn(async (entry: AuditEntryInput): Promise<AuditEntry> => ({
      ...entry,
      seq: 1,
      hash: 'fake-hash',
      prevHash: 'fake-prev-hash',
    })),
    async *read() {
      // not exercised by any investigation spec
    },
    async verifyChain() {
      return { valid: true };
    },
  };
}

/** A read-only ToolHandler stub recording every call (by name) into `calls`, in order. */
export function jsonTool(name: string, result: unknown, calls: string[]): ToolHandler {
  return {
    name,
    description: name,
    async execute() {
      calls.push(name);
      return JSON.stringify(result);
    },
  };
}

/**
 * A ToolHandler stub that reproduces the shared toolError() shape every tool in
 * packages/orbit-posture/src/tools/*.ts returns on a K8s API failure
 * (`{error:'k8s-api-error', tool, message}`, JSON-stringified) — for testing that
 * investigations surface a clear, attributable error via dispatchAndParse() instead of
 * silently treating a failed tool call as real cluster data.
 */
export function errorJsonTool(name: string, message: string, calls: string[]): ToolHandler {
  return {
    name,
    description: name,
    async execute() {
      calls.push(name);
      return JSON.stringify({ error: 'k8s-api-error', tool: name, message });
    },
  };
}

/**
 * A deterministic, fully-typed fake LLMClient (no `as any`/`as unknown as` cast) that routes
 * on whether the fixed system-preamble content contains 'verdict' — matching this package's
 * two distinct instruction preambles (TRIAGE_INSTRUCTION_PREAMBLE / VERDICT_INSTRUCTION_PREAMBLE)
 * without depending on their exact text. Mirrors orbit-identity's/orbit-network's/
 * orbit-workloads' own test-helpers.ts.
 */
export function scriptedClient(responses: Record<string, unknown>): LLMClient {
  const client: LLMClient = {
    provider: 'openai', auth: 'api-key', model: { id: 'stub', tier: 'routine' },
    with() { return client; },
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const firstMessage = req.messages[0]!;
      const content = typeof firstMessage.content === 'string' ? firstMessage.content : '';
      const key = firstMessage.role === 'system' && content.includes('verdict')
        ? 'verdict'
        : 'triage';
      return {
        content: [{ type: 'text', text: JSON.stringify(responses[key]) }],
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: 'end_turn',
      };
    },
    async *stream() { yield { type: 'stop', stopReason: 'end_turn' }; },
    cacheControl(block) { return block; },
  };
  return client;
}
