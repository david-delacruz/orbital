import { describe, expect, test, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { containsWriteVerb, remoteClientOptions, type RemoteClusterConfig } from '@orbital/core';
import { buildOrbitRegistries } from './orbit-registries.js';

const cfg: RemoteClusterConfig = {
  name: 'remote-b', displayName: 'remote-b', server: 'https://172.18.0.3:6443',
  credentialsDir: '/etc/orbital-clusters/creds/remote-b', namespaces: ['orbital-evals'],
  scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3600000,
};

const EXPECTED = {
  workloads: ['list_pods', 'list_deployments', 'list_events', 'read_pod_logs', 'list_role_bindings', 'list_cluster_role_bindings'],
  network: ['list_network_policies', 'list_services'],
  identity: ['list_pods', 'list_role_bindings', 'list_cluster_role_bindings', 'list_roles', 'list_cluster_roles'],
  posture: ['list_pods', 'list_role_bindings', 'list_roles', 'list_cluster_roles', 'list_network_policies'],
};

function namesOf(registries: ReturnType<typeof buildOrbitRegistries>) {
  return {
    workloads: registries.workloads.toSpecs().map((s) => s.name),
    network: registries.network.toSpecs().map((s) => s.name),
    identity: registries.identity.toSpecs().map((s) => s.name),
    posture: registries.posture.toSpecs().map((s) => s.name),
  };
}

describe('buildOrbitRegistries', () => {
  test('a remote KubeConfig yields exactly the 18 read tools and none matches the write-verb denylist (PP4)', () => {
    const loadFromDefault = vi.spyOn(KubeConfig.prototype, 'loadFromDefault');
    const loadFromFile = vi.spyOn(KubeConfig.prototype, 'loadFromFile');
    const kc = new KubeConfig();
    kc.loadFromOptions(remoteClientOptions(cfg));

    const names = namesOf(buildOrbitRegistries(kc));

    expect(names).toEqual(EXPECTED);
    const all = Object.values(names).flat();
    expect(all).toHaveLength(18);
    expect(all.filter((n) => containsWriteVerb(n))).toEqual([]);
    // The remote path never loads the in-cluster ServiceAccount or a kubeconfig file.
    expect(loadFromDefault).not.toHaveBeenCalled();
    expect(loadFromFile).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  test('without a KubeConfig the local path still loads the default config', () => {
    const loadFromDefault = vi.spyOn(KubeConfig.prototype, 'loadFromDefault').mockImplementation(() => {});
    vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockImplementation(() => ({}) as never);
    const names = namesOf(buildOrbitRegistries());
    expect(names).toEqual(EXPECTED);
    expect(loadFromDefault).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
