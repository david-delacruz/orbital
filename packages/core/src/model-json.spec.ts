import { describe, test, expect } from 'vitest';
import { z } from 'zod';
import { stripJsonFence, parseModelJson, jsonSchemaInstruction, responseText, parseModelOutput, ModelOutputEmptyError, ModelOutputNotJsonError, ModelOutputWrongShapeError } from './model-json.js';

describe('stripJsonFence', () => {
  test('returns bare JSON unchanged', () => {
    expect(stripJsonFence('{"a":1}')).toBe('{"a":1}');
  });

  test('strips a ```json fence', () => {
    expect(stripJsonFence('```json\n{\n  "a": 1\n}\n```')).toBe('{\n  "a": 1\n}');
  });

  test('strips an untagged ``` fence and surrounding whitespace', () => {
    expect(stripJsonFence('\n```\n{"a":1}\n```\n')).toBe('{"a":1}');
  });

  test('takes the fenced block when the model adds prose around it', () => {
    expect(stripJsonFence('Here is the finding:\n```json\n{"a":1}\n```\nHope that helps.')).toBe('{"a":1}');
  });
});

describe('parseModelJson', () => {
  test('parses fenced and bare JSON to the same value', () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 });
  });

  test('throws a named error, with only the length, on text that holds no JSON object', () => {
    expect(() => parseModelJson('not json')).toThrow(ModelOutputNotJsonError);
    expect(() => parseModelJson('not json')).toThrow(/8 chars/);
    expect(() => parseModelJson('{"a": 1')).toThrow(ModelOutputNotJsonError); // truncated, never closed
  });

  test('reads the JSON object out of a reply that wraps it in prose', () => {
    expect(parseModelJson('Here is the analysis:\n{"ok": true, "n": {"x": 1}}\nHope this helps.')).toEqual({ ok: true, n: { x: 1 } });
  });

  test('braces and escaped quotes inside strings do not end the object early', () => {
    expect(parseModelJson('Result: {"s": "a } b \\" { c", "k": 2} done')).toEqual({ s: 'a } b " { c', k: 2 });
  });

  test('skips a leading brace pair that is not JSON and finds the real object', () => {
    expect(parseModelJson('use {curly} braces: {"ok": true}')).toEqual({ ok: true });
  });

  test('valid JSON is parsed as before, including a fenced one', () => {
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
});

describe('parseModelOutput', () => {
  const Schema = z.object({ ok: z.boolean(), subject: z.object({ namespace: z.string() }) });

  test('returns the parsed value when the reply matches', () => {
    expect(parseModelOutput(Schema, '{"ok":true,"subject":{"namespace":"n"}}')).toEqual({ ok: true, subject: { namespace: 'n' } });
  });

  test('names the failing fields and codes, and never includes a value', () => {
    let error: unknown;
    try {
      parseModelOutput(Schema, '{"ok":"SECRET-VALUE","subject":{}}');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ModelOutputWrongShapeError);
    const wrong = error as ModelOutputWrongShapeError;
    expect(wrong.issues).toEqual(expect.arrayContaining(['ok:invalid_type', 'subject.namespace:invalid_type']));
    expect(wrong.message).not.toContain('SECRET-VALUE');
  });

  test('still reports non-JSON and prose-wrapped replies as before', () => {
    expect(() => parseModelOutput(Schema, 'nope')).toThrow(ModelOutputNotJsonError);
    expect(parseModelOutput(Schema, 'Here: {"ok":false,"subject":{"namespace":"x"}}').ok).toBe(false);
  });
});

describe('responseText', () => {
  test('skips the empty text block a thinking block is mapped to', () => {
    const text = responseText([
      { type: 'text', text: '' },
      { type: 'text', text: '{"ok":true}' },
    ]);
    expect(text).toBe('{"ok":true}');
    expect(parseModelJson(text)).toEqual({ ok: true });
  });

  test('returns the first non-empty text block and ignores non-text blocks', () => {
    expect(responseText([{ type: 'tool_use' }, { type: 'text', text: '  ' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('a');
  });

  test('throws ModelOutputEmptyError when no block has text', () => {
    expect(() => responseText([])).toThrow(ModelOutputEmptyError);
    expect(() => responseText([{ type: 'text', text: '' }, { type: 'text', text: '  ' }])).toThrow(ModelOutputEmptyError);
  });
});

describe('jsonSchemaInstruction', () => {
  test('embeds the schema property names and forbids fences', () => {
    const text = jsonSchemaInstruction(z.object({ incidentDetected: z.boolean(), summary: z.string() }));
    expect(text).toContain('incidentDetected');
    expect(text).toContain('summary');
    expect(text).toMatch(/no markdown fences/i);
  });
});
