import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { computeInvestigationHealth } from './investigation-health.js';

const NOW = Date.parse('2026-10-06T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

function at(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function failure(msAgo: number, cause?: string): Verdict {
  const why = cause ? `error (${cause})` : 'error';
  return {
    id: `VRD-inconclusive-${msAgo}-${Math.random()}`, severity: 'LOW', confidence: 0, confidenceRationale: '', status: 'Inconclusive',
    issuedAt: at(msAgo), title: 'Inconclusive: kind', whatHappened: `Investigation "kind" did not complete: ${why}.`,
    timeline: [{ time: at(msAgo), orbit: 'Orchestrator', summary: 'error', detail: '' }],
    evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: { namespace: 'apps' }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
  };
}

function finding(msAgo: number): Verdict {
  return { ...failure(msAgo), status: 'Open', title: 'Real finding', whatHappened: 'x', timeline: [{ time: at(msAgo), orbit: 'Workloads', summary: 's', detail: 'd' }] };
}

describe('computeInvestigationHealth', () => {
  test('a quiet system with no failures is not failing', () => {
    expect(computeInvestigationHealth([], NOW, 15 * MIN)).toEqual({
      failing: false, failedInWindow: 0, lastFailureAt: null, cause: null, lastFindingAt: null,
    });
  });

  test('a whole tick of failed investigations is reported with its cause and the last real finding', () => {
    const cause = 'the model provider account is out of credit (billing)';
    const verdicts = [
      ...Array.from({ length: 10 }, (_, i) => failure(5 * MIN + i, cause)),
      finding(36 * HOUR),
    ];
    const h = computeInvestigationHealth(verdicts, NOW, 15 * MIN);
    expect(h.failing).toBe(true);
    expect(h.failedInWindow).toBe(10);
    expect(h.cause).toBe(cause);
    expect(h.lastFindingAt).toBe(at(36 * HOUR));
    expect(h.lastFailureAt).toBe(at(5 * MIN));
  });

  test('one or two stray failures (a timeout) do not flip the whole system to failing', () => {
    expect(computeInvestigationHealth([failure(MIN), failure(2 * MIN)], NOW, 15 * MIN).failing).toBe(false);
  });

  test('old failures outside the window do not count', () => {
    const old = Array.from({ length: 10 }, (_, i) => failure(5 * HOUR + i));
    expect(computeInvestigationHealth(old, NOW, 15 * MIN).failing).toBe(false);
  });

  test('a real finding newer than the failures means the system has recovered', () => {
    const verdicts = [...Array.from({ length: 5 }, (_, i) => failure(30 * MIN + i)), finding(5 * MIN)];
    expect(computeInvestigationHealth(verdicts, NOW, 15 * MIN).failing).toBe(false);
  });

  test('a failure with no recognised cause reports a null cause, not a guess', () => {
    const h = computeInvestigationHealth(Array.from({ length: 4 }, (_, i) => failure(MIN + i)), NOW, 15 * MIN);
    expect(h.failing).toBe(true);
    expect(h.cause).toBeNull();
  });

  test('the window scales with a long schedule interval so a slow cadence is not misread', () => {
    const verdicts = Array.from({ length: 5 }, (_, i) => failure(2 * HOUR + i));
    expect(computeInvestigationHealth(verdicts, NOW, 15 * MIN).failing).toBe(false);
    expect(computeInvestigationHealth(verdicts, NOW, 2 * HOUR).failing).toBe(true);
  });
});
