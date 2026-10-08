import { describe, test, expect, vi } from 'vitest';
import type { CoreV1Api } from '@kubernetes/client-node';
import { redactSecrets } from '@orbital/core';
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
      limitBytes: 1_048_576,
    });
  });

  test('always bounds the response size with a 1 MiB limitBytes, whatever tailLines is requested', async () => {
    const core = fakeCore('log line');
    const tool = createReadPodLogsTool(core);
    await tool.execute({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      container: 'checkout',
      tailLines: 500,
    });
    expect(core.readNamespacedPodLog).toHaveBeenCalledWith(
      expect.objectContaining({ limitBytes: 1_048_576 }),
    );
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

  test('clamps a negative tailLines request to the default, rather than passing it through unvalidated', async () => {
    const core = fakeCore('log line');
    const tool = createReadPodLogsTool(core);
    await tool.execute({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      container: 'checkout',
      tailLines: -5,
    });
    expect(core.readNamespacedPodLog).toHaveBeenCalledWith(
      expect.objectContaining({ tailLines: 200 }),
    );
  });

  test('clamps a NaN tailLines request to the default, rather than passing it through unvalidated', async () => {
    const core = fakeCore('log line');
    const tool = createReadPodLogsTool(core);
    await tool.execute({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      container: 'checkout',
      tailLines: NaN,
    });
    expect(core.readNamespacedPodLog).toHaveBeenCalledWith(
      expect.objectContaining({ tailLines: 200 }),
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

  test('logs the failure via console.error so it is visible to an operator running the real system, not only returned as a string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const core = {
        readNamespacedPodLog: vi.fn().mockRejectedValue(new Error('pods "x" not found')),
      } as unknown as CoreV1Api;
      const tool = createReadPodLogsTool(core);
      await tool.execute({ name: 'x', namespace: 'orbital-evals', container: 'checkout' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('read_pod_logs');
      expect(errorSpy.mock.calls[0]?.join(' ')).toContain('not found');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('tool name and inputSchema are correct', () => {
    const tool = createReadPodLogsTool(fakeCore('log line'));
    expect(tool.name).toBe('read_pod_logs');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['name', 'namespace', 'container'],
    });
  });

  test('redacts secret values before returning logs (tool boundary)', async () => {
    const raw =
      '2026-09-09T10:00:00Z DB_PASSWORD=hunter2\n' +
      '2026-09-09T10:00:01Z Authorization: Bearer abcdefghijklmnop1234\n' +
      '2026-09-09T10:00:02Z GET /healthz 200\n';
    const tool = createReadPodLogsTool(fakeCore(raw));
    const parsed = JSON.parse(
      await tool.execute({ name: 'checkout-7d9', namespace: 'orbital-evals', container: 'checkout' }),
    );
    expect(parsed.logs).not.toContain('hunter2');
    expect(parsed.logs).not.toContain('abcdefghijklmnop1234');
    expect(parsed.logs).toContain('DB_PASSWORD=[REDACTED:secret]');
    expect(parsed.logs).toContain('Authorization: Bearer [REDACTED:bearer]');
    expect(parsed.logs).toContain('2026-09-09T10:00:02Z GET /healthz 200\n');
    expect(Object.keys(parsed)).toEqual(['logs']);
  });

  test('output equals JSON.stringify({ logs: redactSecrets(raw) })', async () => {
    const raw = 'x password=abc123 y\nBearer abcdefghijklmnop1234\nplain line\n';
    const tool = createReadPodLogsTool(fakeCore(raw));
    const result = await tool.execute({
      name: 'checkout-7d9',
      namespace: 'orbital-evals',
      container: 'checkout',
    });
    expect(result).toBe(JSON.stringify({ logs: redactSecrets(raw) }));
  });
});
