import { describe, test, expect, vi } from 'vitest';
import type { AppsV1Api, V1DeploymentList } from '@kubernetes/client-node';
import { createListDeploymentsTool } from './list-deployments.js';

function fakeApps(deploymentList: V1DeploymentList): AppsV1Api {
  return { listNamespacedDeployment: vi.fn().mockResolvedValue(deploymentList) } as unknown as AppsV1Api;
}

const SAMPLE_DEPLOYMENT_LIST: V1DeploymentList = {
  items: [
    {
      metadata: {
        name: 'checkout',
        namespace: 'orbital-evals',
        annotations: { 'orbital.dev/previous-image': 'checkout:1.1.0' },
      },
      spec: {
        replicas: 3,
        template: { spec: { containers: [{ name: 'checkout', image: 'checkout:1.2.0' }] } },
      },
      status: { readyReplicas: 3 },
    },
  ],
} as unknown as V1DeploymentList;

describe('list_deployments tool', () => {
  test('returns a JSON summary including replicas and previous-image annotation', async () => {
    const tool = createListDeploymentsTool(fakeApps(SAMPLE_DEPLOYMENT_LIST));
    const result = await tool.execute({ namespace: 'orbital-evals' });
    const parsed = JSON.parse(result);
    expect(parsed.deployments).toHaveLength(1);
    expect(parsed.deployments[0]).toMatchObject({
      name: 'checkout',
      namespace: 'orbital-evals',
      replicas: 3,
      readyReplicas: 3,
      previousImageAnnotation: 'checkout:1.1.0',
      containers: [{ name: 'checkout', image: 'checkout:1.2.0' }],
    });
  });

  test('calls the underlying API with exactly the requested namespace', async () => {
    const apps = fakeApps(SAMPLE_DEPLOYMENT_LIST);
    const tool = createListDeploymentsTool(apps);
    await tool.execute({ namespace: 'orbital-evals' });
    expect(apps.listNamespacedDeployment).toHaveBeenCalledWith({ namespace: 'orbital-evals' });
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const apps = {
      listNamespacedDeployment: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
    } as unknown as AppsV1Api;
    const tool = createListDeploymentsTool(apps);
    const result = await tool.execute({ namespace: 'x' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'list_deployments' });
    expect(parsed.message).toContain('forbidden');
  });

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const apps = {
        listNamespacedDeployment: vi.fn().mockRejectedValue(new Error('namespaces "x" is forbidden')),
      } as unknown as AppsV1Api;
      const tool = createListDeploymentsTool(apps);
      await tool.execute({ namespace: 'x' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('list_deployments');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('forbidden');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createListDeploymentsTool(fakeApps(SAMPLE_DEPLOYMENT_LIST));
    expect(tool.name).toBe('list_deployments');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['namespace'],
    });
  });
});
