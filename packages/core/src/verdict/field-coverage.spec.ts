import { describe, test, expect } from 'vitest';
import { vrd0142Fixture } from './__fixtures__/vrd-0142.js';
import { orbitsInvolved } from './verdict.js';

// Mirrors every field enumerated in docs/screens/verdict-detail-fields.md,
// PLUS the two `recommendation.reversibility*` fields below, which are
// NOT on that screen doc (the Verdict.dc.html artboard never renders
// reversibility) but ARE mandated directly by plan_v1.md line 48's own
// Phase 1 prose ("Recommendation (action, blast radius, reversibility)")
// -- a higher-authority source than the screen artboard for this one
// field. Those two rows are marked `source: 'plan_v1.md'`; all other
// rows are screen-doc-sourced (the default, unmarked).
// `path` is a dot-path into vrd0142Fixture; `derived` is set for fields
// intentionally NOT stored (computed at render/query time) -- each such
// entry names exactly what they are derived from, per the field-inventory
// doc's own "derived, not stored" notes.
const SCREEN_FIELDS: Array<{ field: string; path?: string; derived?: string; source?: 'plan_v1.md' }> = [
  { field: 'header.id', path: 'id' },
  { field: 'header.severity', path: 'severity' },
  { field: 'header.confidence', path: 'confidence' },
  { field: 'header.confidenceRationale', path: 'confidenceRationale' },
  { field: 'header.status', path: 'status' },
  { field: 'header.issuedAt', path: 'issuedAt' },
  { field: 'header.orbitsInvolved', derived: 'orbitsInvolved(verdict) -- distinct orbits in timeline' },
  { field: 'header.title', path: 'title' },
  { field: 'header.whatHappened', path: 'whatHappened' },
  { field: 'timeline[].time', path: 'timeline.0.time' },
  { field: 'timeline[].orbit', path: 'timeline.0.orbit' },
  { field: 'timeline[].summary', path: 'timeline.0.summary' },
  { field: 'timeline[].detail', path: 'timeline.0.detail' },
  { field: 'timeline[].evidenceRef', path: 'timeline.0.evidenceRef' },
  { field: 'timeline[].evidenceRef source label (joined via evidence[].id)', derived: 'evidence.find(e => e.id === entry.evidenceRef).source' },
  { field: 'evidence[].id', path: 'evidence.0.id' },
  { field: 'evidence[].source', path: 'evidence.0.source' },
  { field: 'evidence[].timestamp', path: 'evidence.0.timestamp' },
  { field: 'evidence[].rawFields', path: 'evidence.0.rawFields' },
  { field: 'evidence[].raw event link', path: 'evidence.0.rawEventRef' },
  { field: 'checked[].claim', path: 'checked.0.claim' },
  { field: 'checked[].reason', path: 'checked.0.reason' },
  { field: 'checked[].reassuring', path: 'checked.0.reassuring' },
  { field: 'recommendation.action', path: 'recommendation.action' },
  { field: 'recommendation.suggestedManifests', path: 'recommendation.suggestedManifests' },
  { field: 'recommendation.blastRadius', path: 'recommendation.blastRadius' },
  { field: 'recommendation.reversibility', path: 'recommendation.reversibility', source: 'plan_v1.md' },
  { field: 'recommendation.reversibilityNote', path: 'recommendation.reversibilityNote', source: 'plan_v1.md' },
  { field: 'affectedAsset.pod', path: 'affectedAsset.pod' },
  { field: 'affectedAsset.namespace', path: 'affectedAsset.namespace' },
  { field: 'affectedAsset.node', path: 'affectedAsset.node' },
  { field: 'affectedAsset.image', path: 'affectedAsset.image' },
  { field: 'affectedAsset.service acct (serviceAccount)', path: 'affectedAsset.serviceAccount' },
  { field: 'affectedAsset.owner', path: 'affectedAsset.owner' },
  { field: 'affectedAsset.replicas', path: 'affectedAsset.replicas' },
  { field: 'investigationTrace.durationSeconds', path: 'investigationTrace.durationSeconds' },
  { field: 'investigationTrace.costEur', path: 'investigationTrace.costEur' },
  { field: 'investigationTrace.steps[].tier', path: 'investigationTrace.steps.0.tier' },
  { field: 'investigationTrace.steps[].actor', path: 'investigationTrace.steps.1.actor' },
  { field: 'investigationTrace.steps[].description', path: 'investigationTrace.steps.0.description' },
  { field: 'investigationTrace.steps[].durationSeconds', path: 'investigationTrace.steps.0.durationSeconds' },
  { field: 'recommendation.suggestedManifests[].type', path: 'recommendation.suggestedManifests.0.type' },
  { field: 'recommendation.suggestedManifests[].undoHint', path: 'recommendation.suggestedManifests.0.undoHint' },
  { field: 'header.confidenceFactors[].delta', path: 'confidenceFactors.0.delta' },
  { field: 'header.confidenceFactors[].reason', path: 'confidenceFactors.0.reason' },
  { field: 'related[].title', path: 'relatedVerdicts.0.title' },
  { field: 'related[].id', path: 'relatedVerdicts.0.id' },
  { field: 'related[].orbit', path: 'relatedVerdicts.0.orbit' },
  { field: 'related[].severityDot', path: 'relatedVerdicts.0.severity' },
  { field: 'related[].timeAgo', derived: 'relatedVerdicts[].issuedAt -- UI computes relative time at render' },
  { field: 'related[].relation', path: 'relatedVerdicts.0.relation' },
];

function getByPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc === null || acc === undefined) return undefined;
    return (acc as Record<string, unknown>)[key];
  }, obj);
}

describe('verdict-detail screen field coverage (docs/screens/verdict-detail-fields.md) + plan_v1.md-mandated fields', () => {
  for (const entry of SCREEN_FIELDS) {
    const sourceLabel = entry.source === 'plan_v1.md' ? ' [plan_v1.md-sourced, not on screen]' : '';
    test(`covers: ${entry.field}${sourceLabel}`, () => {
      if (entry.field === 'timeline[].evidenceRef source label (joined via evidence[].id)') {
        // Real join assertion (not tautological): every timeline entry with a
        // non-empty evidenceRef must resolve against evidence[].id in the
        // fixture, proving the join actually works against real data rather
        // than just asserting a hardcoded description string is non-empty.
        const entriesWithRef = vrd0142Fixture.timeline.filter((t) => t.evidenceRef);
        expect(entriesWithRef.length).toBeGreaterThan(0); // sanity: fixture exercises the join
        for (const timelineEntry of entriesWithRef) {
          const matched = vrd0142Fixture.evidence.find((e) => e.id === timelineEntry.evidenceRef);
          expect(matched).toBeDefined();
          expect(matched?.source).toEqual(expect.any(String));
        }
        return;
      }
      if (entry.field === 'related[].timeAgo') {
        // Real assertion (not tautological): issuedAt must be a non-empty,
        // parseable timestamp a UI could actually derive a relative time from.
        const issuedAt = vrd0142Fixture.relatedVerdicts[0]?.issuedAt;
        expect(typeof issuedAt).toBe('string');
        expect(issuedAt).not.toHaveLength(0);
        expect(Number.isNaN(Date.parse(issuedAt!))).toBe(false);
        return;
      }
      if (entry.derived) {
        expect(entry.derived.length).toBeGreaterThan(0);
        return;
      }
      const value = getByPath(vrd0142Fixture, entry.path!);
      expect(value).not.toBeUndefined();
    });
  }

  test('orbitsInvolved() is derivable from the fixture and non-empty', () => {
    expect(orbitsInvolved(vrd0142Fixture).length).toBeGreaterThan(0);
  });
});
