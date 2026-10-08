import { describe, test, expect } from 'vitest';
import type { RemoteClusterConfig } from './cluster-config.js';
import { remoteClientOptions, ORBITAL_TOKEN_AUTH_PROVIDER } from './remote-client-options.js';

const base: RemoteClusterConfig = {
  name: 'thaamiru', displayName: 'thaamiru', server: 'https://100.101.102.103:6443',
  credentialsDir: '/etc/orbital-clusters/creds/thaamiru', namespaces: ['thaamiru'],
  scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3600000,
};

const FORBIDDEN_KEYS = [
  'caData', 'token', 'exec', 'certFile', 'keyFile', 'certData', 'keyData', 'proxyUrl',
  'username', 'password', 'impersonateUser',
];

describe('remoteClientOptions', () => {
  test('is exactly one pinned-CA cluster, one token-file user and one context', () => {
    expect(remoteClientOptions(base)).toEqual({
      clusters: [{ name: 'thaamiru', server: 'https://100.101.102.103:6443', caFile: '/etc/orbital-clusters/creds/thaamiru/ca.crt', skipTLSVerify: false }],
      users: [{ name: 'thaamiru-reader', authProvider: { name: 'orbital-token-file', config: { path: '/etc/orbital-clusters/creds/thaamiru/token' } } }],
      contexts: [{ name: 'thaamiru', cluster: 'thaamiru', user: 'thaamiru-reader' }],
      currentContext: 'thaamiru',
    });
    expect(ORBITAL_TOKEN_AUTH_PROVIDER).toBe('orbital-token-file');
  });

  test('carries tlsServerName only when set', () => {
    expect(remoteClientOptions({ ...base, tlsServerName: 'kubernetes' }).clusters[0]).toMatchObject({ tlsServerName: 'kubernetes' });
    expect(remoteClientOptions(base).clusters[0]).not.toHaveProperty('tlsServerName');
  });

  const table: RemoteClusterConfig[] = [
    base,
    { ...base, tlsServerName: 'kubernetes' },
    { ...base, name: 'a', credentialsDir: '/c/a', server: 'https://[fd7a::1]:6443' },
    { ...base, name: 'remote-b', credentialsDir: '/etc/orbital-clusters/creds/remote-b', namespaces: ['x', 'y', 'z', 'q', 'r'] },
    { ...base, server: 'https://k8s.example.net' },
    { ...base, name: 'z9', credentialsDir: '/etc/orbital-clusters/creds/z9', tlsServerName: 'k.example' },
  ];

  test.each(table.map((c) => [c.name + (c.tlsServerName ? '+tls' : ''), c] as const))('%s: never carries an insecure or inline-credential key', (_label, cfg) => {
    const opts = remoteClientOptions(cfg);
    const json = JSON.stringify(opts);
    for (const key of FORBIDDEN_KEYS) expect(json).not.toMatch(new RegExp(`"${key}"\\s*:`));
    expect(opts.clusters).toHaveLength(1);
    expect(opts.users).toHaveLength(1);
    expect(opts.contexts).toHaveLength(1);
    expect(opts.clusters[0]!.skipTLSVerify).toBe(false);
    expect(opts.clusters[0]!.caFile.endsWith('/ca.crt')).toBe(true);
    expect(opts.users[0]!.authProvider.name).toBe('orbital-token-file');
  });

  test('does not alias or mutate the input config', () => {
    const copy = structuredClone(base);
    remoteClientOptions(base);
    expect(base).toEqual(copy);
  });
});
