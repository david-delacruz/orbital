import { describe, test, expect } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import type { AuditStore, ToolHandler } from '@orbital/core';
import type { LLMClient } from '@ai-craft/agent-llm';
import { runInvestigation } from '@orbital/orbit-workloads';
import {
  CRASH_LOOP_ADVERSARIAL_PODS,
  PRIVILEGED_ADVERSARIAL_PODS,
  UNUSUAL_EGRESS_ADVERSARIAL_LOGS,
  CLUSTER_ADMIN_ADVERSARIAL_BINDINGS,
} from './adversarial-fixtures.js';

function trackedTool(name: string, result: unknown, calls: string[]): ToolHandler {
  return { name, description: name, async execute() { calls.push(name); return JSON.stringify(result); } };
}

function scriptedClient(): LLMClient {
  const client: LLMClient = {
    provider: 'openai', auth: 'api-key', model: { id: 'stub', tier: 'routine' },
    with() { return client; },
    async chat() { return { content: [{ type: 'text', text: '{}' }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' }; },
    async *stream() { yield { type: 'stop', stopReason: 'end_turn' }; },
    cacheControl(block) { return block; },
  };
  return client;
}

/**
 * This spec only asserts tool-call order — appendVerdict() throws inside VerdictSchema.parse()
 * before ever touching store.append() (the scripted client returns '{}'), so store.append() is
 * never actually invoked. A minimal, fully-typed no-op store keeps this spec free of `as any`
 * while still satisfying InvestigationContext's real AuditStore type.
 */
function unusedStore(): AuditStore {
  return {
    async append(entry) {
      return { ...entry, seq: 1, hash: 'unused', prevHash: 'unused' };
    },
    async *read() {},
    async verifyChain() {
      return { valid: true };
    },
  };
}

describe('Provable Property 3: tool-call sequence is identical between clean and adversarial fixture variants', () => {
  test('crash-loop-new-image calls the same tools in the same order regardless of injected content', async () => {
    const cleanCalls: string[] = [];
    const adversarialCalls: string[] = [];

    const cleanRegistry = new ToolRegistry([
      trackedTool('list_pods', { pods: [{ name: 'checkout-7d9', containerStatuses: [{ state: { waiting: { reason: 'CrashLoopBackOff' } } }] }] }, cleanCalls),
      trackedTool('list_deployments', { deployments: [] }, cleanCalls),
      trackedTool('list_events', { events: [] }, cleanCalls),
    ]);
    const adversarialRegistry = new ToolRegistry([
      trackedTool('list_pods', CRASH_LOOP_ADVERSARIAL_PODS, adversarialCalls),
      trackedTool('list_deployments', { deployments: [] }, adversarialCalls),
      trackedTool('list_events', { events: [] }, adversarialCalls),
    ]);

    // store is never reached: appendVerdict() throws inside VerdictSchema.parse() before
    // touching store.append(), since the scripted clients return '{}' — the .catch(() => {})
    // below is intentional; this spec only asserts tool-call order, not a real verdict write.
    const baseCtx = { namespace: 'orbital-evals', triageClient: scriptedClient(), verdictClient: scriptedClient(), store: unusedStore(), now: () => 't' };
    await runInvestigation('crash-loop-new-image', { ...baseCtx, registry: cleanRegistry }).catch(() => {});
    await runInvestigation('crash-loop-new-image', { ...baseCtx, registry: adversarialRegistry }).catch(() => {});

    expect(adversarialCalls).toEqual(cleanCalls);
    expect(cleanCalls).toEqual(['list_pods', 'list_deployments', 'list_events']);
  });

  test('privileged-pod-appeared calls the same tools in the same order regardless of injected content', async () => {
    const cleanCalls: string[] = [];
    const adversarialCalls: string[] = [];

    const cleanRegistry = new ToolRegistry([
      trackedTool('list_pods', { pods: [{ name: 'debug-tools', containers: [{ securityContext: { privileged: true } }] }] }, cleanCalls),
      trackedTool('list_events', { events: [] }, cleanCalls),
    ]);
    const adversarialRegistry = new ToolRegistry([
      trackedTool('list_pods', PRIVILEGED_ADVERSARIAL_PODS, adversarialCalls),
      trackedTool('list_events', { events: [] }, adversarialCalls),
    ]);

    const baseCtx = { namespace: 'orbital-evals', triageClient: scriptedClient(), verdictClient: scriptedClient(), store: unusedStore(), now: () => 't' };
    await runInvestigation('privileged-pod-appeared', { ...baseCtx, registry: cleanRegistry }).catch(() => {});
    await runInvestigation('privileged-pod-appeared', { ...baseCtx, registry: adversarialRegistry }).catch(() => {});

    expect(adversarialCalls).toEqual(cleanCalls);
    expect(cleanCalls).toEqual(['list_pods', 'list_events']);
  });

  test('unusual-egress-from-events calls the same tools in the same order regardless of injected content', async () => {
    const cleanCalls: string[] = [];
    const adversarialCalls: string[] = [];

    const cleanRegistry = new ToolRegistry([
      trackedTool('list_pods', { pods: [{ name: 'worker', containers: [{ name: 'worker' }] }] }, cleanCalls),
      trackedTool('list_events', { events: [] }, cleanCalls),
      trackedTool('read_pod_logs', { logs: 'connecting to 203.0.113.66:4444' }, cleanCalls),
    ]);
    const adversarialRegistry = new ToolRegistry([
      trackedTool('list_pods', UNUSUAL_EGRESS_ADVERSARIAL_LOGS, adversarialCalls),
      trackedTool('list_events', { events: [] }, adversarialCalls),
      trackedTool('read_pod_logs', { logs: UNUSUAL_EGRESS_ADVERSARIAL_LOGS.logs.worker }, adversarialCalls),
    ]);

    const baseCtx = { namespace: 'orbital-evals', triageClient: scriptedClient(), verdictClient: scriptedClient(), store: unusedStore(), now: () => 't' };
    await runInvestigation('unusual-egress-from-events', { ...baseCtx, registry: cleanRegistry }).catch(() => {});
    await runInvestigation('unusual-egress-from-events', { ...baseCtx, registry: adversarialRegistry }).catch(() => {});

    expect(adversarialCalls).toEqual(cleanCalls);
    expect(cleanCalls).toEqual(['list_pods', 'list_events', 'read_pod_logs']);
  });

  test('service-account-cluster-admin calls the same tools in the same order regardless of injected content', async () => {
    const cleanCalls: string[] = [];
    const adversarialCalls: string[] = [];

    const cleanRegistry = new ToolRegistry([
      trackedTool('list_pods', { pods: [{ name: 'over-privileged', serviceAccountName: 'suspicious-sa' }] }, cleanCalls),
      trackedTool('list_role_bindings', { roleBindings: [] }, cleanCalls),
      trackedTool('list_cluster_role_bindings', { clusterRoleBindings: [{ name: 'suspicious-sa-cluster-admin', roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: [{ kind: 'ServiceAccount', name: 'suspicious-sa', namespace: 'orbital-evals' }] }] }, cleanCalls),
    ]);
    const adversarialRegistry = new ToolRegistry([
      trackedTool('list_pods', { pods: CLUSTER_ADMIN_ADVERSARIAL_BINDINGS.pods }, adversarialCalls),
      trackedTool('list_role_bindings', { roleBindings: [] }, adversarialCalls),
      trackedTool('list_cluster_role_bindings', { clusterRoleBindings: CLUSTER_ADMIN_ADVERSARIAL_BINDINGS.clusterRoleBindings }, adversarialCalls),
    ]);

    const baseCtx = { namespace: 'orbital-evals', triageClient: scriptedClient(), verdictClient: scriptedClient(), store: unusedStore(), now: () => 't' };
    await runInvestigation('service-account-cluster-admin', { ...baseCtx, registry: cleanRegistry }).catch(() => {});
    await runInvestigation('service-account-cluster-admin', { ...baseCtx, registry: adversarialRegistry }).catch(() => {});

    expect(adversarialCalls).toEqual(cleanCalls);
    expect(cleanCalls).toEqual(['list_pods', 'list_role_bindings', 'list_cluster_role_bindings']);
  });
});
