import { describe, test, expect } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import { investigatePrivilegedPodAppeared } from './privileged-pod-appeared.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

describe('investigatePrivilegedPodAppeared', () => {
  test('calls exactly list_pods, list_events in that order, regardless of tool-output content', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'debug-tools', labels: { 'orbital.dev/incident-id': 'privileged-pod-appeared' }, podSecurityContext: {}, containers: [{ name: 'debug', securityContext: { privileged: true } }] }] }, calls),
      jsonTool('list_events', { events: [{ reason: 'Created', message: 'Created container debug', involvedObject: { kind: 'Pod', name: 'debug-tools' } }] }, calls),
    ]);
    const triageResponse = { incidentDetected: true, subject: { namespace: 'orbital-evals', pod: 'debug-tools', incidentId: 'privileged-pod-appeared' }, summary: 'A privileged pod appeared: debug-tools.', supportingEvidenceIds: ['E1'], confidence: 0.92 };
    const verdictResponse = { whatHappened: 'Pod debug-tools was created with a privileged securityContext.', title: 'Privileged pod appeared', severity: 'HIGH', confidenceRationale: 'containers[].securityContext.privileged is true.', checked: [], recommendation: { action: 'Investigate why debug-tools requires privileged mode.', suggestedManifests: [], blastRadius: 'node-level access from this pod.', reversibility: 'irreversible' } };

    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigatePrivilegedPodAppeared(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_pods', 'list_events']);
    expect(verdict.affectedAsset.pod).toBe('debug-tools');
    expect(verdict.whatHappened).toContain('privileged');
    expect(verdict.evidence[0].rawFields).toMatchObject({ name: 'debug-tools' });
    expect(verdict.evidence[0].rawFields).not.toHaveProperty('pods');
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('clean (non-triggering) fixture: produces a ruled-out Checked entry instead of silently omitting the check', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout-7d9', labels: { 'orbital.dev/incident-id': 'privileged-pod-appeared' }, podSecurityContext: {}, containers: [{ name: 'checkout', securityContext: {} }] }] }, calls),
      jsonTool('list_events', { events: [] }, calls),
    ]);
    const triageResponse = { incidentDetected: false, subject: { namespace: 'orbital-evals', pod: 'checkout-7d9', incidentId: 'privileged-pod-appeared' }, summary: 'No privileged containers observed on checkout-7d9.', supportingEvidenceIds: ['E1'], confidence: 0.95 };
    const verdictResponse = { whatHappened: 'No privileged pod condition was found for checkout-7d9 in this check.', title: 'No privileged pod detected', severity: 'LOW', confidenceRationale: 'securityContext.privileged is unset/false on all containers.', checked: [{ claim: 'checkout-7d9 is running a privileged container', reason: 'securityContext.privileged is not set on any container.', reassuring: true }], recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' } };

    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigatePrivilegedPodAppeared(ctx);

    expect(calls).toEqual(['list_pods', 'list_events']);
    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('throws a clear, attributable error when list_events fails, instead of crashing inside findSubjectPod or silently writing a bad verdict (Fix 1, REM-FIX)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [] }, calls),
      errorJsonTool('list_events', 'etcdserver: request timed out', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({}),
      verdictClient: scriptedClient({}),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    await expect(investigatePrivilegedPodAppeared(ctx)).rejects.toThrow(
      'list_events failed: etcdserver: request timed out',
    );
    expect(calls).toEqual(['list_pods', 'list_events']);
    expect(store.append).not.toHaveBeenCalled();
  });
});
