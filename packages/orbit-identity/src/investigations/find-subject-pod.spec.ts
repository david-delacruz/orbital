import { describe, test, expect, vi } from 'vitest';
import { findSubjectPod } from './find-subject-pod.js';

describe('findSubjectPod (identity orbit)', () => {
  test('matches by the orbital.dev/incident-id pod label, ignoring every other pod in the same namespace-wide list', () => {
    const pods = [
      { name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'excessive-permission-binding' } },
      { name: 'debug-tools', labels: { 'orbital.dev/incident-id': 'other-incident' } },
    ];
    expect(findSubjectPod(pods, { incidentId: 'excessive-permission-binding' })).toEqual(pods[0]);
  });

  test('returns {} — never the full pods array — when no pod carries a matching orbital.dev/incident-id label', () => {
    const pods = [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'other-incident' } }];
    expect(findSubjectPod(pods, { incidentId: 'does-not-exist' })).toEqual({});
  });

  test('returns {} when subject.incidentId is unset (no correlation signal available — the real, non-eval case)', () => {
    const pods = [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'other-incident' } }];
    expect(findSubjectPod(pods, {})).toEqual({});
  });

  test('warns (but still returns the first match, fail-safe) when two pods share the same orbital.dev/incident-id label', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const pods = [
        { name: 'a', labels: { 'orbital.dev/incident-id': 'x' } },
        { name: 'b', labels: { 'orbital.dev/incident-id': 'x' } },
      ];
      const result = findSubjectPod(pods, { incidentId: 'x' });
      expect(result).toEqual(pods[0]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('PRIMARY PATH (production): matches by real pod-name equality (subject.pod) when incidentId is absent', () => {
    const pods = [
      { name: 'over-privileged-7d9f4c9b8-x2k1p', labels: { app: 'over-privileged' } },
      { name: 'debug-tools', labels: { app: 'debug-tools' } },
    ];
    expect(findSubjectPod(pods, { pod: 'over-privileged-7d9f4c9b8-x2k1p' })).toEqual(pods[0]);
  });

  test('PRIMARY PATH (production): matches by real serviceAccount-name equality (subject.serviceAccount) when incidentId is absent', () => {
    const pods = [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa', labels: {} }];
    expect(findSubjectPod(pods, { serviceAccount: 'suspicious-sa' })).toEqual(pods[0]);
  });

  test('PRIMARY PATH takes precedence over the incidentId FALLBACK when both are present', () => {
    const pods = [
      { name: 'real-pod', labels: { 'orbital.dev/incident-id': 'other-incident' } },
      { name: 'label-matched-only', labels: { 'orbital.dev/incident-id': 'excessive-permission-binding' } },
    ];
    expect(findSubjectPod(pods, { pod: 'real-pod', incidentId: 'excessive-permission-binding' })).toEqual(pods[0]);
  });
});
