import { describe, test, expect, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import type { ApiConstructor, ApiType } from '@kubernetes/client-node';
import { createKubeClients } from './kube-client.js';

/** Returns a bare object typed as the requested API class — never actually invokes the real
 *  constructor (which requires a full, non-trivial Configuration), matching this spec's own
 *  need for "some defined value", not a real, working API client. */
function fakeApiClient<T extends ApiType>(_ctor: ApiConstructor<T>): T {
  return {} as T;
}

describe('createKubeClients', () => {
  test('loads default kubeconfig and constructs the 3 typed API clients', () => {
    const loadFromDefault = vi
      .spyOn(KubeConfig.prototype, 'loadFromDefault')
      .mockImplementation(() => {});
    const makeApiClient = vi
      .spyOn(KubeConfig.prototype, 'makeApiClient')
      .mockImplementation(fakeApiClient);

    const clients = createKubeClients();

    expect(loadFromDefault).toHaveBeenCalledTimes(1);
    expect(makeApiClient).toHaveBeenCalledTimes(3);
    expect(clients.core).toBeDefined();
    expect(clients.apps).toBeDefined();
    expect(clients.rbac).toBeDefined();

    loadFromDefault.mockRestore();
    makeApiClient.mockRestore();
  });

  test('loads from an explicit kubeconfig path when provided', () => {
    const loadFromFile = vi
      .spyOn(KubeConfig.prototype, 'loadFromFile')
      .mockImplementation(() => {});
    vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockImplementation(fakeApiClient);

    createKubeClients({ kubeconfigPath: '/tmp/fake-kubeconfig' });

    expect(loadFromFile).toHaveBeenCalledWith('/tmp/fake-kubeconfig');
    loadFromFile.mockRestore();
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
    for (const key of ['core', 'apps', 'rbac']) expect(clients[key as keyof typeof clients]).toBeDefined();
    vi.restoreAllMocks();
  });
});
