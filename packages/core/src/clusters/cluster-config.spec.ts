import { describe, test, expect } from 'vitest';
import { parseClustersFile, ClusterConfigError } from './cluster-config.js';

// The file shape mirrors the chart values: a remote cluster is watched through `watch.namespaces` (ADR 0013 D16).
const entry = {
  name: 'thaamiru', server: 'https://100.101.102.103:6443', credentialsDir: '/etc/orbital-clusters/creds/thaamiru',
  watch: { namespaces: ['thaamiru'] }, maxUsdPerDay: 1,
};
const normalized = {
  name: 'thaamiru', server: 'https://100.101.102.103:6443', credentialsDir: '/etc/orbital-clusters/creds/thaamiru',
  namespaces: ['thaamiru'], maxUsdPerDay: 1,
};
const file = (...clusters: unknown[]) => ({ version: 1, clusters });
const parse = (...clusters: unknown[]) => parseClustersFile(file(...clusters), { globalMaxUsdPerDay: 3 });

describe('parseClustersFile', () => {
  test('applies defaults and normalizes watch.namespaces to namespaces', () => {
    expect(parse(entry)).toEqual([
      { ...normalized, displayName: 'thaamiru', scheduleOffsetMs: 0, probeTimeoutMs: 5000, backoffMaxMs: 3600000 },
    ]);
  });

  test('keeps an explicit displayName, tlsServerName and offsets', () => {
    expect(parse({ ...entry, displayName: 'Thaamiru box', tlsServerName: 'kubernetes', scheduleOffsetMs: 300000 })[0]).toMatchObject({
      displayName: 'Thaamiru box', tlsServerName: 'kubernetes', scheduleOffsetMs: 300000,
    });
  });

  test('empty tlsServerName is treated as unset', () => {
    expect(parse({ ...entry, tlsServerName: '' })[0]).not.toHaveProperty('tlsServerName');
  });

  test('an empty clusters list is valid (zero-config)', () => {
    expect(parse()).toEqual([]);
  });

  test('accepts an IPv6 server and a hostname server', () => {
    expect(parse({ ...entry, server: 'https://[fd7a:115c:a1e0::1]:6443' })).toHaveLength(1);
    expect(parse({ ...entry, server: 'https://k8s.example.net' })).toHaveLength(1);
  });

  test.each([
    [{ ...entry, name: 'local' }, /reserved/],
    [{ ...entry, name: 'Bad' }, /name/],
    [{ ...entry, server: 'http://100.1.1.1:6443' }, /server/],
    [{ ...entry, server: 'https://h:6443/k8s' }, /server/],
    [{ ...entry, server: 'https://h:6443/' }, /server/],
    [{ ...entry, server: 'https://user@h:6443' }, /server/],
    [{ ...entry, watch: { namespaces: [] } }, /namespaces/],
    [{ ...entry, watch: { namespaces: ['a', 'b', 'c', 'd', 'e', 'f'] } }, /namespaces/],
    [{ ...entry, watch: { namespaces: ['Bad_NS'] } }, /namespaces/],
    [{ ...entry, watch: { namespaces: ['a', 'a'] } }, /duplicate namespace/],
    [{ ...entry, watch: {} }, /namespaces/],
    [{ ...entry, watch: { namespaces: ['a'], all: true } }, /all/],
    [{ ...entry, watch: { namespaces: ['a'], namespaceSelector: { team: 'x' } } }, /namespaceSelector/],
    [{ ...entry, watch: { namespaces: ['a'], exclude: ['b'] } }, /exclude/],
    [{ ...entry, namespaces: ['a'] }, /namespaces/],
    [{ ...entry, credentialsDir: 'relative' }, /credentialsDir/],
    [{ ...entry, credentialsDir: '/etc/../etc/x' }, /credentialsDir/],
    // Fable review SHOULD 6: only the chart's per-cluster mount, never the pod's own ServiceAccount token directory
    [{ ...entry, credentialsDir: '/var/run/secrets/kubernetes.io/serviceaccount' }, /credentialsDir/],
    [{ ...entry, credentialsDir: '/etc/orbital-clusters/creds/' }, /credentialsDir/],
    [{ ...entry, credentialsDir: '/etc/orbital-clusters/creds/a/b' }, /credentialsDir/],
    [{ ...entry, credentialsDir: '/etc/orbital-clusters/creds/..' }, /credentialsDir/],
    [{ ...entry, credentialsDir: '/etc/orbital-clusters/config' }, /credentialsDir/],
    [{ ...entry, maxUsdPerDay: 0 }, /maxUsdPerDay/],
    [{ ...entry, skipTLSVerify: true }, /skipTLSVerify/],
    [{ ...entry, token: 'x' }, /token/],
    [{ ...entry, kubeconfig: 'x' }, /kubeconfig/],
  ])('rejects %j', (bad, msg) => {
    expect(() => parse(bad)).toThrow(ClusterConfigError);
    expect(() => parse(bad)).toThrow(msg);
  });

  test('rejects duplicate names', () => {
    expect(() => parse(entry, entry)).toThrow(/duplicate/);
  });

  test('remote caps must leave the local cluster a reserve when a global cap is set', () => {
    expect(() => parse({ ...entry, maxUsdPerDay: 3 })).toThrow(/reserve/);
    expect(() => parse({ ...entry, maxUsdPerDay: 1.5 }, { ...entry, name: 'b', maxUsdPerDay: 1.5 })).toThrow(/reserve/);
    expect(parse({ ...entry, maxUsdPerDay: 2.9 })).toHaveLength(1);
    expect(parseClustersFile(file({ ...entry, maxUsdPerDay: 3 }), { globalMaxUsdPerDay: 0 })).toHaveLength(1);
  });

  test('rejects an unknown file version and more than 8 clusters', () => {
    expect(() => parseClustersFile({ version: 2, clusters: [] }, { globalMaxUsdPerDay: 3 })).toThrow(ClusterConfigError);
    const nine = Array.from({ length: 9 }, (_, i) => ({ ...entry, name: `c${i}`, maxUsdPerDay: 0.1 }));
    expect(() => parseClustersFile(file(...nine), { globalMaxUsdPerDay: 0 })).toThrow(ClusterConfigError);
  });

  test('rejects a non-object file and extra top-level keys', () => {
    expect(() => parseClustersFile('x', { globalMaxUsdPerDay: 3 })).toThrow(ClusterConfigError);
    expect(() => parseClustersFile({ version: 1, clusters: [], extra: 1 }, { globalMaxUsdPerDay: 3 })).toThrow(ClusterConfigError);
  });

  test('error messages never echo values of the input (tokens, paths, servers)', () => {
    const messages: string[] = [];
    for (const bad of [
      { ...entry, token: 'SECRET-123' },
      { ...entry, kubeconfig: 'SECRET-123' },
      { ...entry, server: 'https://SECRET-123@h:6443' },
      { ...entry, credentialsDir: 'SECRET-123' },
      { ...entry, maxUsdPerDay: 'SECRET-123' },
      { ...entry, watch: { namespaces: ['SECRET-123'] } },
      { ...entry, name: 'SECRET-123' },
    ]) {
      try { parse(bad); } catch (e) { messages.push(String((e as Error).message)); }
    }
    expect(messages).toHaveLength(7);
    for (const m of messages) expect(m).not.toContain('SECRET-123');
  });
});
