import { describe, test, expect, vi } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { investigateCrossNamespaceRoleBinding } from './cross-namespace-role-binding.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

const CLEAN_VERDICT_RESPONSE = {
  whatHappened: 'No cross-namespace RoleBinding subject was found in orbital-evals.',
  title: 'No cross-namespace RoleBinding detected',
  severity: 'LOW',
  confidenceRationale: 'Every RoleBinding subject either has no explicit namespace or matches ctx.namespace.',
  checked: [{ claim: 'a RoleBinding subject references a different namespace', reason: 'No RoleBinding subject has an explicit differing namespace.', reassuring: true }],
  recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' },
};

const FLAGGED_VERDICT_RESPONSE = {
  whatHappened: 'RoleBinding cross-ns-binding references a ServiceAccount subject in a different namespace.',
  title: 'Cross-namespace RoleBinding subject',
  severity: 'MEDIUM',
  confidenceRationale: 'Subject namespace differs from the RoleBinding\'s own namespace.',
  checked: [],
  recommendation: { action: 'Verify the cross-namespace subject is intentional.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
};

describe('investigateCrossNamespaceRoleBinding', () => {
  test('calls exactly list_role_bindings({namespace: ctx.namespace}) — no other tool', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{
          name: 'cross-ns-binding', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'cross-namespace-role-binding' },
          roleRef: { kind: 'Role', name: 'viewer' },
          subjects: [{ kind: 'ServiceAccount', name: 'other-sa', namespace: 'kube-system' }],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'kube-system', roleBindingName: 'cross-ns-binding', incidentId: 'cross-namespace-role-binding' },
      summary: 'RoleBinding cross-ns-binding references a ServiceAccount subject in kube-system, not orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.88,
    };
    const store = fakeAuditStore();
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }),
      store,
      now: () => '2026-09-10T12:00:00.000Z',
    };

    const verdict = await investigateCrossNamespaceRoleBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(calls).toEqual(['list_role_bindings']);
    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    // ADR 0011 D5: the verdict is filed under the namespace the code investigated (where the binding lives); the foreign subject namespace stays in the evidence and the narrative.
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals', owner: 'cross-ns-binding' });
    expect(verdict.evidence[0].rawFields).toEqual({
      roleBindings: [{
        name: 'cross-ns-binding', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'cross-namespace-role-binding' },
        roleRef: { kind: 'Role', name: 'viewer' },
        subjects: [{ kind: 'ServiceAccount', name: 'other-sa', namespace: 'kube-system' }],
      }],
    });
    expect(verdict.evidence[0].rawEventRef).toBe('k8s://orbital-evals/rolebindings/cross-ns-binding');
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(a) subject kind ServiceAccount with an explicit namespace differing from ctx.namespace flags', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'viewer' }, subjects: [{ kind: 'ServiceAccount', name: 'sa1', namespace: 'kube-system' }] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'kube-system', roleBindingName: 'rb1' },
      summary: 'RoleBinding rb1 has a ServiceAccount subject in kube-system, differing from orbital-evals.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateCrossNamespaceRoleBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(VerdictSchema.parse(verdict)).toBeTruthy();
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals', owner: 'rb1' }); // ADR 0011 D5, see above
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('(b) subject namespace unset does NOT flag (defaults to the RoleBinding\'s own namespace per real K8s semantics)', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'viewer' }, subjects: [{ kind: 'ServiceAccount', name: 'sa1' }] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', roleBindingName: 'rb1' },
      summary: 'RoleBinding rb1\'s ServiceAccount subject has no explicit namespace — defaults to orbital-evals, not cross-namespace.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateCrossNamespaceRoleBinding(ctx);

    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('(c) subject kind User/Group does NOT flag regardless of any namespace value', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'viewer' }, subjects: [{ kind: 'User', name: 'alice@example.com', namespace: 'kube-system' }] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', roleBindingName: 'rb1' },
      summary: 'RoleBinding rb1\'s only subject is a User, not a ServiceAccount — namespace is not meaningful for User/Group subjects.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateCrossNamespaceRoleBinding(ctx);

    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('(d) subject namespace explicitly equal to ctx.namespace does NOT flag', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'viewer' }, subjects: [{ kind: 'ServiceAccount', name: 'sa1', namespace: 'orbital-evals' }] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', roleBindingName: 'rb1' },
      summary: 'RoleBinding rb1\'s ServiceAccount subject namespace matches orbital-evals — not cross-namespace.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: CLEAN_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateCrossNamespaceRoleBinding(ctx);

    expect(verdict).toBeNull();
    expect(store.append).not.toHaveBeenCalled();
  });

  test('evidence.rawFields.roleBindings resolves via triage.subject.roleBindingName (the real, model-populated field) — the real, non-eval case; incidentId is never populated by a real model and is not required', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'viewer' }, subjects: [{ kind: 'ServiceAccount', name: 'sa1', namespace: 'kube-system' }] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      // No subject.incidentId — mirrors a real, non-eval triage response.
      subject: { namespace: 'kube-system', roleBindingName: 'rb1' },
      summary: 'RoleBinding rb1 has a cross-namespace ServiceAccount subject.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };

    const verdict = await investigateCrossNamespaceRoleBinding(ctx);

    if (!verdict) throw new Error('expected a verdict, got null');

    expect(verdict.evidence[0].rawFields).toEqual({
      roleBindings: [{
        name: 'rb1', namespace: 'orbital-evals', labels: {},
        roleRef: { kind: 'Role', name: 'viewer' },
        subjects: [{ kind: 'ServiceAccount', name: 'sa1', namespace: 'kube-system' }],
      }],
    });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('evidence.rawFields.roleBindings is [] and a warning is logged when triage.subject.roleBindingName is set but resolves to no actual RoleBinding', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_role_bindings', {
        roleBindings: [{ name: 'rb1', namespace: 'orbital-evals', labels: {}, roleRef: { kind: 'Role', name: 'viewer' }, subjects: [{ kind: 'ServiceAccount', name: 'sa1', namespace: 'kube-system' }] }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'kube-system', roleBindingName: 'does-not-exist' },
      summary: 'RoleBinding does-not-exist has a cross-namespace ServiceAccount subject.',
      supportingEvidenceIds: ['E1'],
      confidence: 0.9,
    };
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({ triage: triageResponse }), verdictClient: scriptedClient({ verdict: FLAGGED_VERDICT_RESPONSE }), store, now: () => '2026-09-10T12:00:00.000Z' };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const verdict = await investigateCrossNamespaceRoleBinding(ctx);
      if (!verdict) throw new Error('expected a verdict, got null');

      expect(verdict.evidence[0].rawFields).toEqual({ roleBindings: [] });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain('does-not-exist');
      expect(store.append).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('throws a clear, attributable error when list_role_bindings fails, instead of crashing or silently writing a bad verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      errorJsonTool('list_role_bindings', 'rolebindings.rbac.authorization.k8s.io is forbidden', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = { registry, namespace: 'orbital-evals', triageClient: scriptedClient({}), verdictClient: scriptedClient({}), store, now: () => '2026-09-10T12:00:00.000Z' };

    await expect(investigateCrossNamespaceRoleBinding(ctx)).rejects.toThrow(
      'list_role_bindings failed: rolebindings.rbac.authorization.k8s.io is forbidden',
    );
    expect(calls).toEqual(['list_role_bindings']);
    expect(store.append).not.toHaveBeenCalled();
  });
});
