import { describe, test, expect } from 'vitest';
import { z } from 'zod';
import { stripJsonFence, parseModelJson, jsonSchemaInstruction, responseText } from './model-json.js';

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

  test('still throws on text that is not JSON', () => {
    expect(() => parseModelJson('not json')).toThrow(SyntaxError);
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

  test('falls back to an empty object when no block has text', () => {
    expect(responseText([])).toBe('{}');
    expect(responseText([{ type: 'text', text: '' }])).toBe('{}');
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
