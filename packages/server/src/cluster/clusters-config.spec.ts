import { afterEach, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CLUSTER_CONFIG_ERROR_MESSAGE, readServerClusters } from './clusters-config.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-server-clusters-'));
afterEach(() => vi.restoreAllMocks());

function file(body: unknown): string {
  const p = path.join(dir, `c-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
  return p;
}
const entry = (over: Record<string, unknown> = {}) => ({
  name: 'remote-b', server: 'https://192.0.2.10:6443', credentialsDir: '/etc/orbital-clusters/creds/remote-b',
  watch: { namespaces: ['orbital-evals'] }, maxUsdPerDay: 1, ...over,
});

describe('readServerClusters', () => {
  test('with no clusters env: only the local cluster, named from the cluster name env and the static namespace', () => {
    const r = readServerClusters({ ORBITAL_CLUSTER_NAME: ' ovh-k3s ', ORBITAL_WATCH_NAMESPACE: 'apps' });
    expect(r.local).toEqual({ id: 'local', displayName: 'ovh-k3s', kind: 'in-cluster', namespaces: ['apps'] });
    expect(r.remote).toEqual([]);
  });

  test('local display name falls back to "local"; a scope that is not one fixed namespace lists none', () => {
    const r = readServerClusters({ ORBITAL_WATCH_ALL: 'true' });
    expect(r.local.displayName).toBe('local');
    expect(r.local.namespaces).toEqual([]);
  });

  test('remote entries come from ORBITAL_CLUSTERS_PATH, validated against the global cap', () => {
    const p = file({ version: 1, clusters: [entry()] });
    const r = readServerClusters({ ORBITAL_CLUSTERS_PATH: p, ORBITAL_MAX_USD_PER_DAY: '5' });
    expect(r.remote.map((c) => ({ name: c.name, ns: c.namespaces, dir: c.credentialsDir }))).toEqual([
      { name: 'remote-b', ns: ['orbital-evals'], dir: '/etc/orbital-clusters/creds/remote-b' },
    ]);
  });

  test('a cap sum that leaves no reserve gives local only plus one error that does not echo the file', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = file({ version: 1, clusters: [entry({ maxUsdPerDay: 5 })] });
    const r = readServerClusters({ ORBITAL_CLUSTERS_PATH: p, ORBITAL_MAX_USD_PER_DAY: '5' });
    expect(r.remote).toEqual([]);
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0]![0])).not.toContain('192.0.2.10');
  });

  test.each([
    ['unreadable path', () => path.join(dir, 'missing.json')],
    ['malformed json', () => file('{"version":1,"clusters":[{"name":"x","server":"https://192.0.2.10:6443","token":"SECRET-TOKEN-VALUE"')],
  ])('%s: local only, one error, no file contents or path in it', (_n, mk) => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = mk();
    const r = readServerClusters({ ORBITAL_CLUSTERS_PATH: p });
    expect(r.remote).toEqual([]);
    expect(err).toHaveBeenCalledTimes(1);
    const line = String(err.mock.calls[0]![0]);
    expect(line).not.toContain('SECRET-TOKEN-VALUE');
    expect(line).not.toContain(p);
  });

  test('NODE_TLS_REJECT_UNAUTHORIZED=0 disables remote clusters (the pinned CA would mean nothing)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = file({ version: 1, clusters: [entry()] });
    const r = readServerClusters({ ORBITAL_CLUSTERS_PATH: p, ORBITAL_MAX_USD_PER_DAY: '5', NODE_TLS_REJECT_UNAUTHORIZED: '0' });
    expect(r.remote).toEqual([]);
  });

  describe('a clusters file that exists but cannot be used is loud, not silent (every remote vanishing was invisible)', () => {
    const bad: Array<[string, () => { env: Record<string, string> }]> = [
      ['duplicate namespace', () => ({ env: { ORBITAL_CLUSTERS_PATH: file({ version: 1, clusters: [entry({ watch: { namespaces: ['a', 'a'] } })] }) } })],
      ['unknown key', () => ({ env: { ORBITAL_CLUSTERS_PATH: file({ version: 1, clusters: [entry({ token: 'SECRET-TOKEN-VALUE' })] }) } })],
      ['unreadable path', () => ({ env: { ORBITAL_CLUSTERS_PATH: path.join(dir, 'missing.json') } })],
      ['malformed json', () => ({ env: { ORBITAL_CLUSTERS_PATH: file('{"version":1,') } })],
      ['TLS verification disabled', () => ({ env: { ORBITAL_CLUSTERS_PATH: file({ version: 1, clusters: [entry()] }), ORBITAL_MAX_USD_PER_DAY: '5', NODE_TLS_REJECT_UNAUTHORIZED: '0' } })],
    ];
    test.each(bad)('%s: one ERROR line and a fixed configError sentence', (_n, mk) => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { env } = mk();
      const r = readServerClusters(env);
      expect(r.remote).toEqual([]);
      expect(r.configError).toBe(CLUSTER_CONFIG_ERROR_MESSAGE);
      expect(err).toHaveBeenCalledTimes(1);
      const line = String(err.mock.calls[0]![0]);
      expect(line.startsWith('[server] ERROR ')).toBe(true);
      expect(line).not.toContain('SECRET-TOKEN-VALUE');
      expect(line).not.toContain(env.ORBITAL_CLUSTERS_PATH!);
    });

    test('the sentence is fixed text: no address, path, namespace or value', () => {
      expect(CLUSTER_CONFIG_ERROR_MESSAGE).toBe('The remote clusters configuration is invalid; no remote cluster is observed until it is fixed. See the server log.');
    });

    test('no configError when the path is unset or the file is valid', () => {
      expect(readServerClusters({}).configError).toBeUndefined();
      const p = file({ version: 1, clusters: [entry()] });
      expect(readServerClusters({ ORBITAL_CLUSTERS_PATH: p, ORBITAL_MAX_USD_PER_DAY: '5' }).configError).toBeUndefined();
      expect('configError' in readServerClusters({})).toBe(false);
    });
  });
});
