import { afterEach, describe, expect, test, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import type { RemoteClusterConfig } from '@orbital/core';
import { buildRemoteKubeConfig } from './remote-kubeconfig.js';
import { createClusterApis } from './cluster-reader.js';

afterEach(() => vi.restoreAllMocks());

const config = (over: Partial<RemoteClusterConfig> = {}): RemoteClusterConfig => ({
  name: 'remote-b', displayName: 'remote-b', server: 'https://192.0.2.10:6443', credentialsDir: '/etc/orbital-clusters/creds/remote-b',
  namespaces: ['orbital-evals'], scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3600000, ...over,
});

describe('server buildRemoteKubeConfig', () => {
  test('pins the CA, never skips TLS verification, and carries no token, exec or client key', () => {
    const kc = buildRemoteKubeConfig(config({ tlsServerName: 'kubernetes' }));
    const cluster = kc.getCurrentCluster()!;
    expect(cluster).toMatchObject({ server: 'https://192.0.2.10:6443', skipTLSVerify: false, caFile: '/etc/orbital-clusters/creds/remote-b/ca.crt', tlsServerName: 'kubernetes' });
    const user = kc.getCurrentUser()!;
    expect(user.authProvider?.name).toBe('orbital-token-file');
    expect(user.token ?? user.exec ?? user.certFile ?? user.keyFile ?? user.certData ?? user.keyData).toBeUndefined();
  });

  test('never loads the pod\'s ServiceAccount or a kubeconfig file, and createClusterApis uses the injected config as is', () => {
    const loadFromDefault = vi.spyOn(KubeConfig.prototype, 'loadFromDefault');
    const loadFromFile = vi.spyOn(KubeConfig.prototype, 'loadFromFile');
    const kc = buildRemoteKubeConfig(config());
    const apis = createClusterApis(kc);
    expect(Object.keys(apis).sort()).toEqual(['apps', 'core', 'networking', 'rbac']);
    expect(loadFromDefault).not.toHaveBeenCalled();
    expect(loadFromFile).not.toHaveBeenCalled();
  });
});
