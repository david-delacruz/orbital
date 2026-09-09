import { describe, test, expect, vi } from 'vitest';
import type { CoreV1Api } from '@kubernetes/client-node';
import { createReadPodLogsTool } from './read-pod-logs.js';

function fakeCore(logText: string): CoreV1Api {
  return { readNamespacedPodLog: vi.fn().mockResolvedValue(logText) } as unknown as CoreV1Api;
}

describe('read_pod_logs tool', () => {
  test('returns the raw log text under a logs key', async () => {
    const tool = createReadPodLogsTool(fakeCore('2026-09-09T10:00:00Z connection refused\n'));
    const result = await tool.execute({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      container: 'checkout',
    });
    const parsed = JSON.parse(result);
    expect(parsed).toEqual({ logs: '2026-09-09T10:00:00Z connection refused\n' });
  });

  test('calls the underlying API with the requested name/namespace/container and a default tailLines', async () => {
    const core = fakeCore('log line');
    const tool = createReadPodLogsTool(core);
    await tool.execute({ name: 'checkout-7d9', namespace: 'orbital-evals', container: 'checkout' });
    expect(core.readNamespacedPodLog).toHaveBeenCalledWith({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      container: 'checkout',
      tailLines: 200,
      timestamps: true,
    });
  });

  test('clamps an oversized tailLines request to the 500-line maximum', async () => {
    const core = fakeCore('log line');
    const tool = createReadPodLogsTool(core);
    await tool.execute({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      container: 'checkout',
      tailLines: 999999,
    });
    expect(core.readNamespacedPodLog).toHaveBeenCalledWith(
      expect.objectContaining({ tailLines: 500 }),
    );
  });

  test('returns a structured tool-error string (does not throw) when the API call rejects', async () => {
    const core = {
      readNamespacedPodLog: vi.fn().mockRejectedValue(new Error('pods "x" not found')),
    } as unknown as CoreV1Api;
    const tool = createReadPodLogsTool(core);
    const result = await tool.execute({ name: 'x', namespace: 'orbital-evals', container: 'checkout' });
    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ error: 'k8s-api-error', tool: 'read_pod_logs' });
    expect(parsed.message).toContain('not found');
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createReadPodLogsTool(fakeCore('log line'));
    expect(tool.name).toBe('read_pod_logs');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['name', 'namespace', 'container'],
    });
  });
});
