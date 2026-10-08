import { describe, test, expect, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import type { ApiConstructor, ApiType } from '@kubernetes/client-node';
import { createKubeClients } from './kube-client.js';

/** Returns a bare object typed as the requested API class, never invoking the real constructor. */
function fakeApiClient<T extends ApiType>(_ctor: ApiConstructor<T>): T {
  return {} as T;
}

describe('createKubeClients', () => {
  test('loads default kubeconfig and constructs the 3 typed API clients', () => {
    const loadFromDefault = vi.spyOn(KubeConfig.prototype, 'loadFromDefault').mockImplementation(() => {});
    const makeApiClient = vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockImplementation(fakeApiClient);

    const clients = createKubeClients();

    expect(loadFromDefault).toHaveBeenCalledTimes(1);
    expect(makeApiClient).toHaveBeenCalledTimes(3);
    for (const key of ['core', 'rbac', 'networking']) expect(clients[key as keyof typeof clients]).toBeDefined();
    vi.restoreAllMocks();
  });

  test('loads from an explicit kubeconfig path when provided', () => {
    const loadFromFile = vi.spyOn(KubeConfig.prototype, 'loadFromFile').mockImplementation(() => {});
    vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockImplementation(fakeApiClient);

    createKubeClients({ kubeconfigPath: '/tmp/fake-kubeconfig' });

    expect(loadFromFile).toHaveBeenCalledWith('/tmp/fake-kubeconfig');
    vi.restoreAllMocks();
  });

  test('uses an injected KubeConfig as is (remote clusters, ADR 0013)', () => {
    const loadFromDefault = vi.spyOn(KubeConfig.prototype, 'loadFromDefault');
    const loadFromFile = vi.spyOn(KubeConfig.prototype, 'loadFromFile');
    const kc = new KubeConfig();
    const make = vi.spyOn(kc, 'makeApiClient').mockImplementation(fakeApiClient);
    const clients = createKubeClients({ kubeConfig: kc, kubeconfigPath: '/ignored' });
    expect(loadFromDefault).not.toHaveBeenCalled();
    expect(loadFromFile).not.toHaveBeenCalled();
    expect(make).toHaveBeenCalledTimes(3);
    for (const key of ['core', 'rbac', 'networking']) expect(clients[key as keyof typeof clients]).toBeDefined();
    vi.restoreAllMocks();
  });
});
