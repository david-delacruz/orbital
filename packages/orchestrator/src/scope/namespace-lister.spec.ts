import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import { FAILURE_CAUSE, containsWriteVerb, kubeDeniedCause } from '@orbital/core';
import { classifyDiscoveryFailure, createNamespaceLister } from './namespace-lister.js';

describe('createNamespaceLister', () => {
  const items = [
    { metadata: { name: 'team-a' }, status: { phase: 'Active' } },
    { metadata: { name: 'gone' }, status: { phase: 'Terminating' } },
    { metadata: {} },
  ];

  test('lists namespaces without a selector outside selector mode, mapping name and phase', async () => {
    const core = { listNamespace: vi.fn(async () => ({ items })) };
    const lister = createNamespaceLister(core);
    await expect(lister()).resolves.toEqual([
      { name: 'team-a', phase: 'Active' },
      { name: 'gone', phase: 'Terminating' },
    ]);
    expect(core.listNamespace).toHaveBeenCalledWith({});
  });

  test('passes the label selector in selector mode only', async () => {
    const core = { listNamespace: vi.fn(async () => ({ items: [] })) };
    await createNamespaceLister(core, 'team=x')();
    expect(core.listNamespace).toHaveBeenCalledWith({ labelSelector: 'team=x' });
  });

  test('a rejected list propagates (the run classifies it)', async () => {
    const core = { listNamespace: vi.fn(async () => { throw new Error('boom'); }) };
    await expect(createNamespaceLister(core)()).rejects.toThrow('boom');
  });
});

// PP11: every Kubernetes method this module calls is read-only.
describe('read-only enumeration', () => {
  test('no method called in namespace-lister.ts matches the write-verb denylist', () => {
    const src = readFileSync(new URL('./namespace-lister.ts', import.meta.url), 'utf8');
    const methods = new Set([...src.matchAll(/\.(\w+)\(/g)].map((m) => m[1]!));
    expect(methods.has('listNamespace')).toBe(true);
    for (const name of methods) expect(containsWriteVerb(name), name).toBe(false);
  });

  test('the startup API check calls only getCode (GET /version), which is not a write verb', () => {
    expect(containsWriteVerb('getCode')).toBe(false);
  });
});

describe('classifyDiscoveryFailure', () => {
  test('maps to fixed causes and never echoes the error text', () => {
    expect(classifyDiscoveryFailure({ code: 403, message: 'User "system:serviceaccount:x:y" cannot list' })).toBe(kubeDeniedCause(''));
    expect(classifyDiscoveryFailure({ statusCode: 401 })).toBe(FAILURE_CAUSE.kubeUnauthorized);
    expect(classifyDiscoveryFailure({ code: 'ECONNREFUSED' })).toBe(FAILURE_CAUSE.kubeUnreachable);
    expect(classifyDiscoveryFailure(new Error('weird'))).toBe(FAILURE_CAUSE.kubeReadFailed);
    expect(classifyDiscoveryFailure(undefined)).toBe(FAILURE_CAUSE.kubeReadFailed);
  });
});
