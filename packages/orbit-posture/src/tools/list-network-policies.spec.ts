import { describe, test, expect, vi } from 'vitest';
import type { NetworkingV1Api, V1NetworkPolicyList } from '@kubernetes/client-node';
import { createListNetworkPoliciesTool } from './list-network-policies.js';

function fakeNetworking(list: V1NetworkPolicyList): NetworkingV1Api {
  return { listNamespacedNetworkPolicy: vi.fn().mockResolvedValue(list) } as unknown as NetworkingV1Api;
}

const SAMPLE_NETWORK_POLICY_LIST: V1NetworkPolicyList = {
  items: [
    {
      metadata: { name: 'allow-egress-all', namespace: 'orbital-evals', labels: { app: 'checkout' } },
      spec: {
        podSelector: { matchLabels: { app: 'checkout' } },
        policyTypes: ['Egress'],
        egress: [{ to: [], ports: [] }],
      },
    },
  ],
} as unknown as V1NetworkPolicyList;

describe('list_network_policies tool', () => {
  test('returns a JSON summary mapping podSelector, policyTypes and egress rules', async () => {
    const tool = createListNetworkPoliciesTool(fakeNetworking(SAMPLE_NETWORK_POLICY_LIST));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.networkPolicies).toHaveLength(1);
    expect(parsed.networkPolicies[0]).toMatchObject({
      name: 'allow-egress-all',
      namespace: 'orbital-evals',
      labels: { app: 'checkout' },
      policyTypes: ['Egress'],
      podSelector: { matchLabels: { app: 'checkout' } },
      egress: [{ to: [], ports: [] }],
    });
  });

  test('calls the underlying API with exactly the requested namespace', async () => {
    const networking = fakeNetworking(SAMPLE_NETWORK_POLICY_LIST);
    const tool = createListNetworkPoliciesTool(networking);
    await tool.execute({ namespace: 'orbital-evals' });
    expect(networking.listNamespacedNetworkPolicy).toHaveBeenCalledWith({ namespace: 'orbital-evals' });
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const networking = {
      listNamespacedNetworkPolicy: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
    } as unknown as NetworkingV1Api;
    const tool = createListNetworkPoliciesTool(networking);
    const result = await tool.execute({ namespace: 'x' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_network_policies' });
    expect(parsed.message).toContain('forbidden');
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createListNetworkPoliciesTool(fakeNetworking(SAMPLE_NETWORK_POLICY_LIST));
    expect(tool.name).toBe('list_network_policies');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['namespace'],
    });
  });
});
