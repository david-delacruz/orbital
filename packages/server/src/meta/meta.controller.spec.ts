import { describe, test, expect } from 'vitest';
import { readClusterMeta } from './meta.controller.js';

describe('readClusterMeta', () => {
  test('returns only the configured fields', () => {
    expect(readClusterMeta({ ORBITAL_CLUSTER_NAME: 'ovh-k3s', ORBITAL_CLUSTER_FLAVOUR: 'k3s', ORBITAL_CLUSTER_NODES: '1' }))
      .toEqual({ clusterName: 'ovh-k3s', flavour: 'k3s', nodes: 1 });
    expect(readClusterMeta({ ORBITAL_CLUSTER_NAME: 'ovh-k3s' })).toEqual({ clusterName: 'ovh-k3s' });
  });

  test('omits empty, blank and invalid values instead of inventing them', () => {
    expect(readClusterMeta({})).toEqual({});
    expect(readClusterMeta({ ORBITAL_CLUSTER_NAME: '  ', ORBITAL_CLUSTER_FLAVOUR: '', ORBITAL_CLUSTER_NODES: '' })).toEqual({});
    expect(readClusterMeta({ ORBITAL_CLUSTER_NODES: 'abc' })).toEqual({});
    expect(readClusterMeta({ ORBITAL_CLUSTER_NODES: '0' })).toEqual({});
    expect(readClusterMeta({ ORBITAL_CLUSTER_NODES: '2.5' })).toEqual({});
  });
});
