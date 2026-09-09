import { describe, test, expect } from 'vitest';
import { EvidenceSchema } from './evidence.js';

describe('EvidenceSchema', () => {
  test('parses a valid evidence item', () => {
    const valid = {
      id: 'E1',
      source: 'Kubernetes audit log',
      timestamp: '2026-09-09T14:02:11.000Z',
      rawFields: { verb: 'create', subresource: 'exec' },
      rawEventRef: 'k8s-audit://prod/2026-09-09T14:02:11.000Z/exec',
    };
    expect(EvidenceSchema.parse(valid)).toEqual(valid);
  });

  test('rejects an evidence item missing rawFields', () => {
    const invalid = { id: 'E1', source: 'x', timestamp: 't', rawEventRef: 'r' };
    expect(() => EvidenceSchema.parse(invalid)).toThrow();
  });

  test('rejects rawFields that is not an object', () => {
    const invalid = { id: 'E1', source: 'x', timestamp: 't', rawFields: 'not-an-object', rawEventRef: 'r' };
    expect(() => EvidenceSchema.parse(invalid)).toThrow();
  });
});
