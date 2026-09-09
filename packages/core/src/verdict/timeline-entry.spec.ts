import { describe, test, expect } from 'vitest';
import { TimelineEntrySchema, OrbitSchema } from './timeline-entry.js';

describe('TimelineEntrySchema', () => {
  test('parses a valid entry with evidenceRef', () => {
    const valid = {
      time: '14:02',
      orbit: 'Identity',
      summary: 'Interactive exec into the pod',
      detail: 'First exec by this user in prod in 90 days.',
      evidenceRef: 'E1',
    };
    expect(TimelineEntrySchema.parse(valid)).toEqual(valid);
  });

  test('parses a valid entry with no evidenceRef (final orchestrator entry)', () => {
    const valid = {
      time: '14:06',
      orbit: 'Orchestrator',
      summary: 'Correlated findings into a verdict',
      detail: 'No new evidence at this step.',
    };
    expect(TimelineEntrySchema.parse(valid)).toEqual(valid);
  });

  test('rejects an orbit not in the fixed 5-value enum', () => {
    const invalid = { time: '14:02', orbit: 'Compute', summary: 's', detail: 'd' };
    expect(() => TimelineEntrySchema.parse(invalid)).toThrow();
  });

  test('OrbitSchema enum has exactly the 5 documented orbits', () => {
    expect(OrbitSchema.options).toEqual(['Identity', 'Workloads', 'Network', 'Posture', 'Orchestrator']);
  });
});
