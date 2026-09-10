import { describe, test, expect } from 'vitest';
import { RecommendationSchema } from './recommendation.js';

describe('RecommendationSchema', () => {
  test('parses a recommendation with an attached manifest and all three plan_v1.md components', () => {
    const valid = {
      action: 'Isolate the pod with an egress NetworkPolicy.',
      suggestedManifests: [{ name: 'isolate.yaml', content: '# manifest' }],
      blastRadius: 'This pod only.',
      reversibility: 'partially_reversible',
      reversibilityNote: 'Isolating the pod is reversible; deleting it is not.',
    };
    expect(RecommendationSchema.parse(valid)).toEqual(valid);
  });

  test('parses a recommendation with zero attached manifests and no reversibilityNote (note is optional)', () => {
    const valid = { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' };
    expect(RecommendationSchema.parse(valid)).toEqual(valid);
  });

  test('rejects a suggestedManifests item missing content', () => {
    const invalid = { action: 'a', suggestedManifests: [{ name: 'x.yaml' }], blastRadius: 'b', reversibility: 'reversible' };
    expect(() => RecommendationSchema.parse(invalid)).toThrow();
  });

  test('rejects a missing reversibility field (plan_v1.md names it as one of Recommendation\'s three required components)', () => {
    const invalid = { action: 'a', suggestedManifests: [], blastRadius: 'b' };
    expect(() => RecommendationSchema.parse(invalid)).toThrow();
  });

  test('rejects an invalid reversibility enum value', () => {
    const invalid = { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'sort-of' };
    expect(() => RecommendationSchema.parse(invalid)).toThrow();
  });

  test('suggestedManifests item accepts and round-trips optional type and undoHint', () => {
    const valid = {
      action: 'a',
      suggestedManifests: [{ name: 'x.yaml', content: 'c', type: 'reversible', undoHint: 'delete the policy' }],
      blastRadius: 'b',
      reversibility: 'reversible',
    };
    expect(RecommendationSchema.parse(valid)).toEqual(valid);
  });

  test('suggestedManifests item is still valid with no type/undoHint (optional, backward-compatible)', () => {
    const valid = { action: 'a', suggestedManifests: [{ name: 'x.yaml', content: 'c' }], blastRadius: 'b', reversibility: 'reversible' };
    const parsed = RecommendationSchema.parse(valid);
    expect(parsed.suggestedManifests[0]?.type).toBeUndefined();
    expect(parsed.suggestedManifests[0]?.undoHint).toBeUndefined();
  });

  test('rejects an invalid suggestedManifests type enum value', () => {
    const invalid = { action: 'a', suggestedManifests: [{ name: 'x.yaml', content: 'c', type: 'oops' }], blastRadius: 'b', reversibility: 'reversible' };
    expect(() => RecommendationSchema.parse(invalid)).toThrow();
  });
});
