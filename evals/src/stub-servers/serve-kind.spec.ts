import { describe, test, expect } from 'vitest';
import { resolveStubKind } from './stub-kind.js';

describe('resolveStubKind', () => {
  test.each(['local', 'byo', 'anthropic'] as const)('accepts %s', (kind) => {
    expect(resolveStubKind(kind)).toBe(kind);
  });
  test.each([undefined, '', 'Anthropic', 'openai'])('rejects %j with the allowed list', (kind) => {
    expect(() => resolveStubKind(kind)).toThrow(/STUB_KIND must be "local", "byo" or "anthropic"/);
  });
});
