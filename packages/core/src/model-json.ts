import { z } from 'zod';

const FENCED_BLOCK = /```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)```/;

/** Models routinely wrap JSON in a markdown fence even when told not to; take the fenced body if present. */
export function stripJsonFence(text: string): string {
  const match = FENCED_BLOCK.exec(text);
  return (match?.[1] ?? text).trim();
}

export function parseModelJson(text: string): unknown {
  return JSON.parse(stripJsonFence(text));
}

/** Code-owned schema text for the system message; never interpolates cluster data. */
export function jsonSchemaInstruction(schema: z.ZodType): string {
  return (
    'Respond with ONLY one JSON object, no markdown fences and no prose, matching this JSON Schema exactly: ' +
    JSON.stringify(z.toJSONSchema(schema))
  );
}

/** The model stopped because it hit max_tokens, so its JSON answer is incomplete. Thrown instead of
 *  letting the parser fail later with an opaque SyntaxError or ZodError. */
export class ModelOutputTruncatedError extends Error {
  override name = 'ModelOutputTruncatedError';
  constructor() {
    super('model output was cut off at max_tokens');
  }
}

// The chat client default (1024) truncates a verdict narrative mid-string.
export const VERDICT_MAX_TOKENS = 4096;
