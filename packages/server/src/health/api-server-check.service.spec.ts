import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { containsWriteVerb } from '@orbital/core';
import { ApiServerCheckService } from './api-server-check.service.js';

describe('ApiServerCheckService', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const env = { KUBERNETES_SERVICE_HOST: '10.96.0.1', ORBITAL_API_SERVER_CIDRS: '10.96.0.1/32' };

  test('starts pending', () => {
    const svc = new ApiServerCheckService({ call: async () => ({}), env });
    expect(svc.status()).toEqual({ state: 'pending', checkedAt: null, hint: null });
  });

  test('onModuleInit checks once: unreachable carries the fixed hint with the allowed CIDRs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const svc = new ApiServerCheckService({ call: () => Promise.reject({ code: 'ETIMEDOUT' }), env });
    await svc.onModuleInit();
    expect(svc.status().state).toBe('unreachable');
    // /health is unauthenticated: the hint names the fix but not the control-plane addresses
    expect(svc.status().hint).not.toContain('10.96.0.1');
    expect(svc.status().hint).toContain('network.apiServer.cidrs');
    svc.onModuleDestroy();
  });

  test('the startup log line keeps the allowed CIDRs and the service host for the operator', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const svc = new ApiServerCheckService({ call: () => Promise.reject({ code: 'ETIMEDOUT' }), env });
    await svc.onModuleInit();
    const line = String(log.mock.calls[0]![0]);
    expect(line).toContain('Allowed now: 10.96.0.1/32');
    expect(line).toContain('resolves the API at 10.96.0.1');
    svc.onModuleDestroy();
  });

  test('re-checks every ORBITAL_API_CHECK_INTERVAL_MS (default 5 minutes) and recovers', async () => {
    const call = vi.fn().mockRejectedValueOnce({ code: 'ETIMEDOUT' }).mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const svc = new ApiServerCheckService({ call, env });
    await svc.onModuleInit();
    expect(svc.status().state).toBe('unreachable');
    await vi.advanceTimersByTimeAsync(299_999);
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(2);
    expect(svc.status().state).toBe('ok');
    svc.onModuleDestroy();
  });

  test('the interval is configurable', async () => {
    const call = vi.fn().mockResolvedValue({});
    const svc = new ApiServerCheckService({ call, env: { ...env, ORBITAL_API_CHECK_INTERVAL_MS: '1000' } });
    await svc.onModuleInit();
    await vi.advanceTimersByTimeAsync(3000);
    expect(call).toHaveBeenCalledTimes(4);
    svc.onModuleDestroy();
  });

  test('onModuleDestroy clears the timer', async () => {
    const call = vi.fn().mockResolvedValue({});
    const svc = new ApiServerCheckService({ call, env });
    await svc.onModuleInit();
    svc.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(call).toHaveBeenCalledTimes(1);
  });

  test('outside a cluster the state is not-in-cluster and the call is never made', async () => {
    const call = vi.fn();
    const svc = new ApiServerCheckService({ call, env: {} });
    await svc.onModuleInit();
    expect(svc.status().state).toBe('not-in-cluster');
    expect(call).not.toHaveBeenCalled();
    svc.onModuleDestroy();
  });

  test('logs once per state change, with the fixed hint and never the raw error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const call = vi.fn().mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:6443 token=SECRET'), { code: 'ECONNREFUSED' }));
    const svc = new ApiServerCheckService({ call, env: { ...env, ORBITAL_API_CHECK_INTERVAL_MS: '1000' } });
    await svc.onModuleInit();
    await vi.advanceTimersByTimeAsync(3000);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]![0]);
    expect(line.startsWith('[server] Kubernetes API server unreachable: ')).toBe(true);
    expect(line).not.toContain('SECRET');
    svc.onModuleDestroy();
  });

  test('an error state logs the error name, code and HTTP status once per state change, never the message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const call = vi.fn().mockRejectedValue(Object.assign(new Error('rate limited at 10.1.2.3 token=SECRET'), { name: 'HttpError', code: 429 }));
    const svc = new ApiServerCheckService({ call, env: { ...env, ORBITAL_API_CHECK_INTERVAL_MS: '1000' } });
    await svc.onModuleInit();
    await vi.advanceTimersByTimeAsync(3000);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]![0]);
    expect(line).toContain('Kubernetes API server error:');
    expect(line).toContain('name=HttpError');
    expect(line).toContain('code=429');
    expect(line).toContain('status=429');
    expect(line).not.toContain('SECRET');
    expect(line).not.toContain('10.1.2.3');
    expect(JSON.stringify(svc.status())).not.toContain('HttpError');
    svc.onModuleDestroy();
  });

  test('PP11: the source only calls GET /version (getCode), which has no write verb', () => {
    const src = readFileSync(new URL('./api-server-check.service.ts', import.meta.url), 'utf8');
    const calls = [...src.matchAll(/\.(getCode|get\w+|list\w+|create\w+|delete\w+|patch\w+|replace\w+)\(/g)].map((m) => m[1]!);
    expect(calls).toEqual(['getCode']);
    for (const c of calls) expect(containsWriteVerb(c)).toBe(false);
  });
});
