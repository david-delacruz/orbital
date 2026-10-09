import type { ChatRequest, LLMClient } from '@ai-craft/agent-llm';
import type { z } from 'zod';
import {
  ModelOutputEmptyError,
  ModelOutputNotJsonError,
  ModelOutputWrongShapeError,
  parseModelOutput,
  responseText,
} from './model-json.js';

type Chat = Pick<LLMClient, 'chat'>;

/** What to tell the model about its unusable reply. Only schema field paths and issue codes, never a
 *  value from the reply. */
function complaint(err: ModelOutputEmptyError | ModelOutputNotJsonError | ModelOutputWrongShapeError): string {
  if (err instanceof ModelOutputEmptyError) return 'it was empty';
  if (err instanceof ModelOutputNotJsonError) return 'it did not contain a JSON object';
  return `these fields were missing or invalid: ${err.issues.join(', ')}`;
}

function isUnusableReply(err: unknown): err is ModelOutputEmptyError | ModelOutputNotJsonError | ModelOutputWrongShapeError {
  return err instanceof ModelOutputEmptyError || err instanceof ModelOutputNotJsonError || err instanceof ModelOutputWrongShapeError;
}

/** Asks the model for a JSON object that matches `schema` and reads it. A reply that is empty, not
 *  JSON, or the wrong shape is retried ONCE, telling the model what was wrong; models occasionally
 *  answer a structured request with prose or a different structure, and one more try almost always
 *  gets the right one. Anything else (a provider error, a timeout, a budget halt) is thrown untouched,
 *  and so is the second failure. The retry goes through the same client, so it is counted by the
 *  same budget and context gates. */
export async function chatForJson<T>(client: Chat, schema: z.ZodType<T>, request: ChatRequest): Promise<T> {
  const first = await client.chat(request);
  let firstText = '';
  try {
    firstText = responseText(first.content);
    return parseModelOutput(schema, firstText);
  } catch (err) {
    if (!isUnusableReply(err)) throw err;
    const retry = await client.chat({
      ...request,
      messages: [
        ...request.messages,
        { role: 'assistant', content: firstText === '' ? '(no text)' : firstText },
        {
          role: 'user',
          content:
            `Your reply could not be used: ${complaint(err)}. ` +
            'Reply again with ONLY the one JSON object that matches the JSON Schema given in the system message, no prose and no markdown.',
        },
      ],
    });
    return parseModelOutput(schema, responseText(retry.content));
  }
}
