import { describe, test, expect, vi } from 'vitest';
import type { CoreV1Api, V1ServiceList } from '@kubernetes/client-node';
import { createListServicesTool } from './list-services.js';

function fakeCore(list: V1ServiceList): CoreV1Api {
  return { listNamespacedService: vi.fn().mockResolvedValue(list) } as unknown as CoreV1Api;
}

const SAMPLE_SERVICE_LIST: V1ServiceList = {
  items: [
    {
      metadata: { name: 'checkout', namespace: 'orbital-evals', labels: { app: 'checkout' } },
      spec: {
        type: 'LoadBalancer',
        ports: [{ port: 443, targetPort: 8443, protocol: 'TCP' }],
      },
    },
  ],
} as unknown as V1ServiceList;

describe('list_services tool', () => {
  test('returns a JSON summary mapping type and ports', async () => {
    const tool = createListServicesTool(fakeCore(SAMPLE_SERVICE_LIST));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.services).toHaveLength(1);
    expect(parsed.services[0]).toMatchObject({
      name: 'checkout',
      namespace: 'orbital-evals',
      labels: { app: 'checkout' },
      type: 'LoadBalancer',
      ports: [{ port: 443, targetPort: 8443, protocol: 'TCP' }],
    });
  });

  test('calls the underlying API with exactly the requested namespace', async () => {
    const core = fakeCore(SAMPLE_SERVICE_LIST);
    const tool = createListServicesTool(core);
    await tool.execute({ namespace: 'orbital-evals' });
    expect(core.listNamespacedService).toHaveBeenCalledWith({ namespace: 'orbital-evals' });
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const core = {
      listNamespacedService: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
    } as unknown as CoreV1Api;
    const tool = createListServicesTool(core);
    const result = await tool.execute({ namespace: 'x' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_services' });
    expect(parsed.message).toContain('forbidden');
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createListServicesTool(fakeCore(SAMPLE_SERVICE_LIST));
    expect(tool.name).toBe('list_services');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['namespace'],
    });
  });
});
