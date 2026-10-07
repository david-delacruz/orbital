import { describe, test, expect } from 'vitest';
import { readClusterMeta } from './meta.controller.js';

const OFF = { remediation: { enabled: false } };

describe('readClusterMeta', () => {
  test('returns only the configured cluster fields (plus the remediation flag)', () => {
    expect(readClusterMeta({ ORBITAL_CLUSTER_NAME: 'ovh-k3s', ORBITAL_CLUSTER_FLAVOUR: 'k3s', ORBITAL_CLUSTER_NODES: '1' }))
      .toEqual({ clusterName: 'ovh-k3s', flavour: 'k3s', nodes: 1, ...OFF });
    expect(readClusterMeta({ ORBITAL_CLUSTER_NAME: 'ovh-k3s' })).toEqual({ clusterName: 'ovh-k3s', ...OFF });
  });

  test('omits empty, blank and invalid values instead of inventing them', () => {
    expect(readClusterMeta({})).toEqual(OFF);
    expect(readClusterMeta({ ORBITAL_CLUSTER_NAME: '  ', ORBITAL_CLUSTER_FLAVOUR: '', ORBITAL_CLUSTER_NODES: '' })).toEqual(OFF);
    expect(readClusterMeta({ ORBITAL_CLUSTER_NODES: 'abc' })).toEqual(OFF);
    expect(readClusterMeta({ ORBITAL_CLUSTER_NODES: '0' })).toEqual(OFF);
    expect(readClusterMeta({ ORBITAL_CLUSTER_NODES: '2.5' })).toEqual(OFF);
  });

  test('remediation.enabled follows ORBITAL_REMEDIATION_ENABLED exactly (fail closed)', () => {
    expect(readClusterMeta({ ORBITAL_REMEDIATION_ENABLED: 'true' }).remediation).toEqual({ enabled: true });
    expect(readClusterMeta({ ORBITAL_REMEDIATION_ENABLED: 'TRUE' }).remediation).toEqual({ enabled: false });
    expect(readClusterMeta({ ORBITAL_REMEDIATION_ENABLED: 'false' }).remediation).toEqual({ enabled: false });
  });
});
