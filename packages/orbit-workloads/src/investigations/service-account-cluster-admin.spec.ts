import { describe, test, expect, vi } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import type { ToolHandler } from '@orbital/core';
import type { LLMClient, ChatRequest, ChatResponse } from '@ai-craft/agent-llm';
import { investigateServiceAccountClusterAdmin } from './service-account-cluster-admin.js';

function jsonTool(name: string, result: unknown, calls: string[]): ToolHandler {
  return {
    name,
    description: name,
    async execute(_input) {
      calls.push(name);
      return JSON.stringify(result);
    },
  };
}

function scriptedClient(responses: Record<string, unknown>): LLMClient {
  return {
    provider: 'openai', auth: 'api-key', model: { id: 'stub', tier: 'routine' },
    with() { return this; },
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const firstMessage = req.messages[0]!;
      const content = typeof firstMessage.content === 'string' ? firstMessage.content : '';
      const key = firstMessage.role === 'system' && content.includes('verdict')
        ? 'verdict'
        : 'triage';
      return { content: [{ type: 'text', text: JSON.stringify(responses[key]) }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' };
    },
    async *stream() { yield { type: 'stop', stopReason: 'end_turn' }; },
    cacheControl(b: unknown) { return b; },
  } as unknown as LLMClient;
}

describe('investigateServiceAccountClusterAdmin', () => {
  test('calls exactly list_pods, list_role_bindings, list_cluster_role_bindings in that order, regardless of tool-output content', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa', labels: { 'orbital.dev/incident-id': 'cluster-admin-sa' } }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'suspicious-binding', roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, calls),
    ]);
    const triageResponse = { incidentDetected: true, subject: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa', incidentId: 'cluster-admin-sa' }, summary: 'ServiceAccount suspicious-sa is bound to cluster-admin.', supportingEvidenceIds: ['E1'], confidence: 0.93 };
    const verdictResponse = { whatHappened: 'ServiceAccount suspicious-sa is bound to the cluster-admin ClusterRole via suspicious-binding.', title: 'ServiceAccount with cluster-admin', severity: 'CRITICAL', confidenceRationale: 'ClusterRoleBinding roleRef.name is cluster-admin and subjects includes suspicious-sa in orbital-evals.', checked: [], recommendation: { action: 'Remove the cluster-admin binding for suspicious-sa.', suggestedManifests: [], blastRadius: 'cluster-wide.', reversibility: 'reversible' } };

    const store = { append: vi.fn(async (entry: unknown) => entry) } as any;
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateServiceAccountClusterAdmin(ctx);

    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings']);
    expect(verdict.affectedAsset.pod).toBeUndefined();
    expect(verdict.whatHappened).toContain('cluster-admin');
    expect(verdict.evidence[0].rawFields).toMatchObject({ name: 'over-privileged' });
    expect(verdict.evidence[0].rawFields).not.toHaveProperty('pods');
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('clean (non-triggering) fixture: a binding referencing a different namespace does not produce a finding', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_pods', { pods: [{ name: 'checkout-7d9', serviceAccountName: 'checkout-sa', labels: { 'orbital.dev/incident-id': 'cluster-admin-sa' } }] }, calls),
      jsonTool('list_role_bindings', { roleBindings: [] }, calls),
      jsonTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'other-ns-binding', roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: [{ kind: 'ServiceAccount', name: 'other-sa', namespace: 'kube-system' }] }] }, calls),
    ]);
    const triageResponse = { incidentDetected: false, subject: { namespace: 'orbital-evals', serviceAccount: 'checkout-sa', incidentId: 'cluster-admin-sa' }, summary: 'No orbital-evals ServiceAccount is bound to cluster-admin.', supportingEvidenceIds: ['E1'], confidence: 0.9 };
    const verdictResponse = { whatHappened: 'No cluster-admin ServiceAccount binding condition was found for orbital-evals in this check.', title: 'No cluster-admin ServiceAccount detected', severity: 'LOW', confidenceRationale: 'The only cluster-admin ClusterRoleBinding references a ServiceAccount in kube-system, not orbital-evals.', checked: [{ claim: 'a ServiceAccount used in orbital-evals is bound to cluster-admin', reason: 'The only cluster-admin ClusterRoleBinding subject is in namespace kube-system, not orbital-evals.', reassuring: true }], recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' } };

    const store = { append: vi.fn(async (entry: unknown) => entry) } as any;
    const ctx = {
      registry,
      namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store,
      now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateServiceAccountClusterAdmin(ctx);

    expect(calls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings']);
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
  });
});
