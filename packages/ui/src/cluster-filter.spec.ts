import { afterEach, describe, expect, test } from 'vitest';
import type { Verdict } from '@orbital/core';
import { ALL_CLUSTERS, filterByCluster, isRemoteVerdict, loadClusterSelection, saveClusterSelection } from './cluster-filter.js';

const v = (id: string, cluster?: string) => ({ id, ...(cluster ? { cluster } : {}) }) as unknown as Verdict;
const list = [v('a'), v('b', 'remote-b'), v('c', 'remote-c'), v('d', 'local')];

afterEach(() => window.localStorage.clear());

describe('filterByCluster', () => {
  test('all clusters keeps every verdict, in order', () => {
    expect(filterByCluster(list, ALL_CLUSTERS).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });
  test('a cluster id keeps only that cluster; "local" includes unstamped verdicts', () => {
    expect(filterByCluster(list, 'remote-b').map((x) => x.id)).toEqual(['b']);
    expect(filterByCluster(list, 'local').map((x) => x.id)).toEqual(['a', 'd']);
    expect(filterByCluster(list, 'nope')).toEqual([]);
  });
  test('isRemoteVerdict: stamped with anything but local', () => {
    expect(isRemoteVerdict(v('a'))).toBe(false);
    expect(isRemoteVerdict(v('d', 'local'))).toBe(false);
    expect(isRemoteVerdict(v('b', 'remote-b'))).toBe(true);
  });
});

describe('cluster selection storage', () => {
  test('defaults to all clusters; a saved valid id round-trips', () => {
    expect(loadClusterSelection()).toBe(ALL_CLUSTERS);
    saveClusterSelection('remote-b');
    expect(loadClusterSelection()).toBe('remote-b');
  });
  test.each(['Bad Name', '<script>', 'x'.repeat(40), ''])('an invalid stored value %j falls back to all clusters', (bad) => {
    window.localStorage.setItem('orbital.cluster', bad);
    expect(loadClusterSelection()).toBe(ALL_CLUSTERS);
  });
  test('a storage that throws never breaks the page', () => {
    const real = Storage.prototype.getItem;
    Storage.prototype.getItem = () => { throw new Error('denied'); };
    try {
      expect(loadClusterSelection()).toBe(ALL_CLUSTERS);
    } finally {
      Storage.prototype.getItem = real;
    }
  });
});
