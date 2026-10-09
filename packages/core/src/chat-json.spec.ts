import { describe, test, expect, vi } from 'vitest';
import { z } from 'zod';
import type { ChatRequest, ChatResponse } from '@ai-craft/agent-llm';
import { chatForJson } from './chat-json.js';
import { ModelOutputNotJsonError, ModelOutputWrongShapeError } from './model-json.js';

const Schema = z.object({ ok: z.boolean(), subject: z.object({ namespace: z.string() }) });
const GOOD = '{"ok":true,"subject":{"namespace":"n"}}';

function reply(text: string): ChatResponse {
  return { content: [{ type: 'text', text: '' }, { type: 'text', text }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' };
}
function clientReturning(...texts: string[]) {
  const chat = vi.fn(async (_req: ChatRequest) => reply(texts.shift() ?? ''));
  return { chat };
}
const REQUEST: ChatRequest = { messages: [{ role: 'system', content: 'schema here' }, { role: 'user', content: 'data' }], maxTokens: 123 };

describe('chatForJson', () => {
  test('a good first reply costs one call', async () => {
    const client = clientReturning(GOOD);
    await expect(chatForJson(client, Schema, REQUEST)).resolves.toEqual({ ok: true, subject: { namespace: 'n' } });
    expect(client.chat).toHaveBeenCalledTimes(1);
  });

  test('a reply with none of the keys is retried once, naming the missing fields, and the second reply is used', async () => {
    const client = clientReturning('{"finding":"x"}', GOOD);
    await expect(chatForJson(client, Schema, REQUEST)).resolves.toEqual({ ok: true, subject: { namespace: 'n' } });
    expect(client.chat).toHaveBeenCalledTimes(2);
    const retry = client.chat.mock.calls[1]![0];
    expect(retry.maxTokens).toBe(123);
    expect(retry.messages.slice(0, 2)).toEqual(REQUEST.messages);
    expect(retry.messages[2]).toEqual({ role: 'assistant', content: '{"finding":"x"}' });
    expect(retry.messages[3]!.content).toContain('ok:invalid_type');
    expect(retry.messages[3]!.content).toContain('subject:invalid_type');
  });

  test('a prose-only reply is retried; an empty one is retried with a placeholder', async () => {
    const prose = clientReturning('I could not find anything.', GOOD);
    await chatForJson(prose, Schema, REQUEST);
    expect(prose.chat.mock.calls[1]![0].messages[3]!.content).toContain('did not contain a JSON object');

    const empty = clientReturning('', GOOD);
    await chatForJson(empty, Schema, REQUEST);
    expect(empty.chat.mock.calls[1]![0].messages[2]).toEqual({ role: 'assistant', content: '(no text)' });
  });

  test('a second unusable reply throws its own named error and is not retried again', async () => {
    const client = clientReturning('{"a":1}', 'still not json');
    await expect(chatForJson(client, Schema, REQUEST)).rejects.toBeInstanceOf(ModelOutputNotJsonError);
    expect(client.chat).toHaveBeenCalledTimes(2);

    const wrong = clientReturning('{"a":1}', '{"b":2}');
    await expect(chatForJson(wrong, Schema, REQUEST)).rejects.toBeInstanceOf(ModelOutputWrongShapeError);
  });

  test('a provider or budget error is thrown untouched, with no retry', async () => {
    const boom = new Error('429 rate limited');
    const client = { chat: vi.fn(async () => { throw boom; }) };
    await expect(chatForJson(client, Schema, REQUEST)).rejects.toBe(boom);
    expect(client.chat).toHaveBeenCalledTimes(1);
  });
});
