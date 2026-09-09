import { describe, test, expect, vi } from 'vitest';
import type { CoreV1Api, V1PodList } from '@kubernetes/client-node';
import { createListPodsTool } from './list-pods.js';

function fakeCore(podList: V1PodList): CoreV1Api {
  return { listNamespacedPod: vi.fn().mockResolvedValue(podList) } as unknown as CoreV1Api;
}

const SAMPLE_POD_LIST: V1PodList = {
  items: [
    {
      metadata: { name: 'checkout-7d9', namespace: 'orbital-evals', labels: { app: 'checkout' }, annotations: {} },
      spec: {
        nodeName: 'kind-control-plane',
        serviceAccountName: 'default',
        securityContext: {},
        containers: [{ name: 'checkout', image: 'checkout:1.2.0', securityContext: {} }],
      },
      status: {
        phase: 'Running',
        containerStatuses: [{ name: 'checkout', ready: true, restartCount: 0, image: 'checkout:1.2.0', state: { running: {} } }],
      },
    },
  ],
} as unknown as V1PodList;

describe('list_pods tool', () => {
  test('returns a JSON summary including image and securityContext fields', async () => {
    const tool = createListPodsTool(fakeCore(SAMPLE_POD_LIST));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.pods).toHaveLength(1);
    expect(parsed.pods[0]).toMatchObject({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      serviceAccountName: 'default',
      containers: [{ name: 'checkout', image: 'checkout:1.2.0', securityContext: {} }],
    });
  });

  test('calls the underlying API with exactly the requested namespace', async () => {
    const core = fakeCore(SAMPLE_POD_LIST);
    const tool = createListPodsTool(core);
    await tool.execute({ namespace: 'orbital-evals' });
    expect(core.listNamespacedPod).toHaveBeenCalledWith({ namespace: 'orbital-evals' });
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const core = {
      listNamespacedPod: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
    } as unknown as CoreV1Api;
    const tool = createListPodsTool(core);
    const result = await tool.execute({ namespace: 'x' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_pods' });
    expect(parsed.message).toContain('forbidden');
  });

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const core = {
        listNamespacedPod: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
      } as unknown as CoreV1Api;
      const tool = createListPodsTool(core);
      await tool.execute({ namespace: 'x' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('list_pods');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('forbidden');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createListPodsTool(fakeCore(SAMPLE_POD_LIST));
    expect(tool.name).toBe('list_pods');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['namespace'],
    });
  });
});
