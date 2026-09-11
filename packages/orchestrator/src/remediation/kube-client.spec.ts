import { describe, test, expect, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import type { ApiConstructor, ApiType } from '@kubernetes/client-node';
import { createRemediationKubeClients } from './kube-client.js';

/** Returns a bare object typed as the requested API class -- never actually invokes the real
 *  constructor (which requires a full, non-trivial Configuration), matching
 *  orbit-workloads/src/kube-client.spec.ts's own fake-client pattern. */
function fakeApiClient<T extends ApiType>(_ctor: ApiConstructor<T>): T {
  return {} as T;
}

describe('createRemediationKubeClients', () => {
  test('loads the default kubeconfig and constructs exactly one typed RbacAuthorizationV1Api client', () => {
    const loadFromDefault = vi
      .spyOn(KubeConfig.prototype, 'loadFromDefault')
      .mockImplementation(() => {});
    const makeApiClient = vi
      .spyOn(KubeConfig.prototype, 'makeApiClient')
      .mockImplementation(fakeApiClient);

    const clients = createRemediationKubeClients();

    expect(loadFromDefault).toHaveBeenCalledTimes(1);
    expect(makeApiClient).toHaveBeenCalledTimes(1);
    expect(clients.rbac).toBeDefined();

    loadFromDefault.mockRestore();
    makeApiClient.mockRestore();
  });
});
