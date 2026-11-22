// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/compact.spec.ts
import { describe, it, expect, vi } from 'vitest';
import type { Message } from '@ai-craft/agent-llm';
import { compactMessages, type LlmCompactor } from './compact.js';

function userMsg(text: string): Message {
  return { role: 'user', content: text };
}
function assistantMsg(text: string): Message {
  return { role: 'assistant', content: text };
}

describe('compactMessages (mirrors createMemoryConsolidateTool\'s caller-injected-LLM shape)', () => {
  it('is a no-op and never calls the llm when too few older messages exist to fold', async () => {
    const messages: Message[] = [
      { role: 'system', content: 'sys' },
      userMsg('u1'),
      assistantMsg('a1'),
    ];
    const llm: LlmCompactor = vi.fn();

    const result = await compactMessages(messages, llm, { keepLastN: 4 });

    expect(result).toEqual(messages);
    expect(llm).not.toHaveBeenCalled();
  });

  it('folds older turns into a synopsis message and preserves the last N turns verbatim', async () => {
    const messages: Message[] = [
      { role: 'system', content: 'sys' },
      userMsg('u1'),
      assistantMsg('a1'),
      userMsg('u2'),
      assistantMsg('a2'),
      userMsg('u3'),
      assistantMsg('a3'),
    ];
    const llm: LlmCompactor = vi.fn(async () => ({ synopsis: 'Summary of early turns' }));

    const result = await compactMessages(messages, llm, { keepLastN: 2 });

    expect(llm).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(4); // system + synopsis + last 2 verbatim
    expect(result[0]).toEqual(messages[0]);
    expect(result[1]!.content).toContain('Summary of early turns');
    expect(result.slice(-2)).toEqual(messages.slice(-2));
  });

  it('compresses oversized tool_result content within folded turns before summarizing', async () => {
    const hugeOutput = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    const toolResultMsg: Message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: hugeOutput }],
    };
    const messages: Message[] = [
      { role: 'system', content: 'sys' },
      toolResultMsg,
      userMsg('u2'),
      assistantMsg('a2'),
      userMsg('u3'),
      assistantMsg('a3'),
    ];
    let capturedOlder: Message[] = [];
    const llm: LlmCompactor = vi.fn(async (older) => {
      capturedOlder = older;
      return { synopsis: 'compacted' };
    });

    await compactMessages(messages, llm, { keepLastN: 2 });

    const foldedToolMsg = capturedOlder.find((m) => Array.isArray(m.content));
    expect(foldedToolMsg).toBeDefined();
    const block = (foldedToolMsg!.content as Array<{ type: string; content: string }>)[0]!;
    expect(block.content.length).toBeLessThan(hugeOutput.length);
    expect(block.content).toContain('truncated');
  });
});
