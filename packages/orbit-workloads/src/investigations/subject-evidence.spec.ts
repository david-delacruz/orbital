import { describe, test, expect } from 'vitest';
import { subjectPodEvidence } from './subject-evidence.js';

const healthy = {
  name: 'web-5b88874bd-aaaaa',
  phase: 'Running',
  containerStatuses: [{ name: 'c', ready: true, restartCount: 0 }],
};
const crashing = {
  name: 'api-7c9d6f5b4-bbbbb',
  phase: 'Running',
  containerStatuses: [{ name: 'c', ready: false, restartCount: 7, state: { waiting: { reason: 'CrashLoopBackOff' } } }],
};

describe('subjectPodEvidence', () => {
  test('returns the matched pod unchanged when the subject resolves', () => {
    expect(subjectPodEvidence([healthy, crashing], { pod: 'api-7c9d6f5b4-bbbbb' })).toEqual(crashing);
  });

  test('when the named pod cannot be found, records what the agent could see and says the subject was not found', () => {
    const raw = subjectPodEvidence([healthy, crashing], { pod: 'api-renamed-by-the-model' });
    expect(raw).toEqual({
      subjectNotFound: 'api-renamed-by-the-model',
      podsInNamespace: 2,
      unhealthyPods: [{ name: 'api-7c9d6f5b4-bbbbb', phase: 'Running', ready: '0/1', restarts: 7, problem: 'CrashLoopBackOff' }],
    });
  });

  test('a namespace-wide finding with no named subject still records the unhealthy pods, never an empty snapshot', () => {
    const raw = subjectPodEvidence([healthy, crashing], {});
    expect(raw.subjectNotFound).toBeNull();
    expect((raw.unhealthyPods as unknown[]).length).toBe(1);
    expect(raw.podsInNamespace).toBe(2);
  });

  test('is bounded and carries only name, phase, readiness, restarts and the problem', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ ...crashing, name: `p-${i}`, labels: { secret: 'x' }, annotations: { a: 'b' } }));
    const raw = subjectPodEvidence(many, {});
    const unhealthy = raw.unhealthyPods as Array<Record<string, unknown>>;
    expect(unhealthy).toHaveLength(20);
    expect(Object.keys(unhealthy[0]).sort()).toEqual(['name', 'phase', 'problem', 'ready', 'restarts']);
    expect(raw.podsInNamespace).toBe(40);
  });

  test('when nothing is unhealthy the snapshot still states the count, so a healthy namespace is not a blank', () => {
    const raw = subjectPodEvidence([healthy], {});
    expect(raw).toEqual({ subjectNotFound: null, podsInNamespace: 1, unhealthyPods: [] });
  });
});
