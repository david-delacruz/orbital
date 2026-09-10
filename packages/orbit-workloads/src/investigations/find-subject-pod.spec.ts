import { describe, test, expect, vi } from 'vitest';
import { findSubjectPod } from './find-subject-pod.js';

describe('findSubjectPod', () => {
  test('matches by the orbital.dev/incident-id pod label, ignoring every other pod in the same namespace-wide list', () => {
    const pods = [
      { name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } },
      { name: 'debug-tools', labels: { 'orbital.dev/incident-id': 'privileged-pod-appeared' } },
    ];
    expect(findSubjectPod(pods, { incidentId: 'privileged-pod-appeared' })).toEqual(pods[1]);
  });

  test('resolves a Deployment-backed subject via its real, ReplicaSet-generated pod name — the exact case a pod-NAME match cannot handle, since Kubernetes assigns a generated name (e.g. checkout-7d9f4c9b8-x2k1p) a static/canned triage response can never predict in advance (see Fresh Review Resolution, THIRD BLOCKING finding)', () => {
    const pods = [
      {
        name: 'checkout-7d9f4c9b8-x2k1p',
        labels: { app: 'checkout', 'orbital.dev/incident-id': 'crash-loop-new-image', 'pod-template-hash': '7d9f4c9b8' },
      },
    ];
    // Before this fix, findSubjectPod matched on subject.pod === p.name; a canned response's
    // static subject.pod value ('checkout') could never equal this real, generated name, so
    // findSubjectPod silently returned {} for this incident. Label matching resolves it
    // correctly regardless of the pod's actual generated name.
    expect(findSubjectPod(pods, { incidentId: 'crash-loop-new-image' })).toEqual(pods[0]);
  });

  test('resolves a serviceAccount-only subject (service-account-cluster-admin) the same way — the label lives on the pod object itself, independent of whether the model resolved a pod name or a service-account name', () => {
    const pods = [
      { name: 'over-privileged', serviceAccountName: 'suspicious-sa', labels: { 'orbital.dev/incident-id': 'cluster-admin-sa' } },
    ];
    expect(findSubjectPod(pods, { incidentId: 'cluster-admin-sa' })).toEqual(pods[0]);
  });

  test('returns {} — never the full pods array — when no pod carries a matching orbital.dev/incident-id label', () => {
    const pods = [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } }];
    expect(findSubjectPod(pods, { incidentId: 'does-not-exist' })).toEqual({});
  });

  test('returns {} when subject.incidentId is unset (no correlation signal available — the real, non-eval case)', () => {
    const pods = [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } }];
    expect(findSubjectPod(pods, {})).toEqual({});
  });

  test('warns (but still returns the first match, fail-safe) when two pods share the same orbital.dev/incident-id label — a real-cluster mislabeling should be visible, not silent', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const pods = [
        { name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } },
        { name: 'checkout-8f2', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } },
      ];
      const result = findSubjectPod(pods, { incidentId: 'crash-loop-new-image' });
      expect(result).toEqual(pods[0]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain('crash-loop-new-image');
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('does not warn when exactly one pod matches the incident-id label', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const pods = [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } }];
      findSubjectPod(pods, { incidentId: 'crash-loop-new-image' });
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('PRIMARY PATH (production): matches by real pod-name equality (subject.pod) when incidentId is absent — a real model reports the actual, dynamically-generated pod name it saw in its own clusterData input, so this is the mechanism that must work outside the eval harness', () => {
    const pods = [
      { name: 'checkout-7d9f4c9b8-x2k1p', labels: { app: 'checkout' } },
      { name: 'debug-tools', labels: { app: 'debug-tools' } },
    ];
    expect(findSubjectPod(pods, { pod: 'checkout-7d9f4c9b8-x2k1p' })).toEqual(pods[0]);
  });

  test('PRIMARY PATH (production): matches by real serviceAccount-name equality (subject.serviceAccount) when incidentId is absent — the service-account-cluster-admin investigation has no pod subject, only a service account', () => {
    const pods = [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa', labels: {} }];
    expect(findSubjectPod(pods, { serviceAccount: 'suspicious-sa' })).toEqual(pods[0]);
  });

  test('warns (but still returns the first match, fail-safe) when two pods share the same serviceAccountName — a common, legitimate shape (multiple replicas of one Deployment sharing one ServiceAccount), same ambiguity-visibility convention as the incidentId fallback branch', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const pods = [
        { name: 'checkout-7d9', serviceAccountName: 'checkout-sa' },
        { name: 'checkout-8f2', serviceAccountName: 'checkout-sa' },
      ];
      const result = findSubjectPod(pods, { serviceAccount: 'checkout-sa' });
      expect(result).toEqual(pods[0]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain('checkout-sa');
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('does not warn when exactly one pod matches subject.serviceAccount', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const pods = [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa', labels: {} }];
      findSubjectPod(pods, { serviceAccount: 'suspicious-sa' });
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('PRIMARY PATH takes precedence over the incidentId FALLBACK when both are present — real-name equality is tried first', () => {
    const pods = [
      { name: 'real-checkout', labels: { 'orbital.dev/incident-id': 'other-incident' } },
      { name: 'label-matched-only', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } },
    ];
    expect(findSubjectPod(pods, { pod: 'real-checkout', incidentId: 'crash-loop-new-image' })).toEqual(pods[0]);
  });

  test('FALLBACK still resolves via incidentId label when subject.pod does not match any real pod name (the eval-harness static-stub-fixture case)', () => {
    const pods = [
      { name: 'checkout-7d9f4c9b8-x2k1p', labels: { 'orbital.dev/incident-id': 'crash-loop-new-image' } },
    ];
    // 'checkout' (a canned stub literal) never equals the real generated name above.
    expect(findSubjectPod(pods, { pod: 'checkout', incidentId: 'crash-loop-new-image' })).toEqual(pods[0]);
  });
});
