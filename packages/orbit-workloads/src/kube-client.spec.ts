import { describe, test, expect, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { createKubeClients } from './kube-client.js';

describe('createKubeClients', () => {
  test('loads default kubeconfig and constructs the 3 typed API clients', () => {
    const loadFromDefault = vi
      .spyOn(KubeConfig.prototype, 'loadFromDefault')
      .mockImplementation(() => {});
    const makeApiClient = vi
      .spyOn(KubeConfig.prototype, 'makeApiClient')
      .mockImplementation((ctor: any) => new ctor());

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
    vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockImplementation(
      (ctor: any) => new ctor(),
    );

    createKubeClients({ kubeconfigPath: '/tmp/fake-kubeconfig' });

    expect(loadFromFile).toHaveBeenCalledWith('/tmp/fake-kubeconfig');
    loadFromFile.mockRestore();
    vi.restoreAllMocks();
  });
});
