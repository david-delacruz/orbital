import { z } from 'zod';

const FENCED_BLOCK = /```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)```/;

/** Models routinely wrap JSON in a markdown fence even when told not to; take the fenced body if present. */
export function stripJsonFence(text: string): string {
  const match = FENCED_BLOCK.exec(text);
  return (match?.[1] ?? text).trim();
}

/** The model replied with no text at all (for example only a thinking block, or a refusal). Thrown
 *  instead of parsing an invented '{}' that would fail later as an opaque ZodError. */
export class ModelOutputEmptyError extends Error {
  override name = 'ModelOutputEmptyError';
  constructor() {
    super('model returned no text');
  }
}

/** The model returned text, but no JSON object could be read from it. Carries only the length, never
 *  the text: model output can quote cluster data. */
export class ModelOutputNotJsonError extends Error {
  override name = 'ModelOutputNotJsonError';
  constructor(readonly length: number) {
    super(`model text (${length} chars) holds no JSON object`);
  }
}

/** The model returned valid JSON, but not in the shape the schema asks for. Carries only the schema's
 *  own field paths and issue codes (for example `subject.namespace:invalid_type`), never a value:
 *  model output can quote cluster data. */
export class ModelOutputWrongShapeError extends Error {
  override name = 'ModelOutputWrongShapeError';
  constructor(readonly issues: string[]) {
    super(`model JSON does not match the schema: ${issues.join(', ')}`);
  }
}

/** Reads a model reply as `schema`, with named errors for every way that can fail. */
export function parseModelOutput<T>(schema: z.ZodType<T>, text: string): T {
  const result = schema.safeParse(parseModelJson(text));
  if (result.success) return result.data;
  const issues = result.error.issues.slice(0, 6).map((issue) => {
    const path = issue.path.map((p) => String(p).slice(0, 40)).join('.') || '(root)';
    return `${path}:${issue.code}`;
  });
  throw new ModelOutputWrongShapeError(issues);
}

/** The text of a chat response: the first NON-EMPTY text block; throws ModelOutputEmptyError when
 *  there is none. Never `content.find(type === 'text')`: the Anthropic client maps a `thinking` block
 *  (adaptive thinking is on by default for the 5.x models) to an EMPTY text block that comes first, so
 *  `find` returned '' and `JSON.parse('')` failed every investigation with a bare SyntaxError. */
export function responseText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  const block = content.find((b) => b.type === 'text' && typeof b.text === 'string' && b.text.trim() !== '');
  if (!block?.text) throw new ModelOutputEmptyError();
  return block.text;
}

/** The first balanced `{...}` in `text`, string-aware, or undefined. For replies that wrap the JSON
 *  object in prose ("Here is the analysis: {...}") despite the instruction not to. */
function firstJsonObject(text: string): string | undefined {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i]!;
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        const candidate = text.slice(start, i + 1);
        try {
          JSON.parse(candidate);
          return candidate;
        } catch {
          break; // not valid JSON from this start; try the next '{'
        }
      }
    }
  }
  return undefined;
}

export function parseModelJson(text: string): unknown {
  const body = stripJsonFence(text);
  try {
    return JSON.parse(body);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    const found = firstJsonObject(body);
    if (found === undefined) throw new ModelOutputNotJsonError(text.length);
    return JSON.parse(found);
  }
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
