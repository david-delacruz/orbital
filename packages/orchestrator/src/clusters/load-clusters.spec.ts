import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadRemoteClusters } from './load-clusters.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-load-clusters-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const entry = {
  name: 'remote-b', server: 'https://172.18.0.3:6443', credentialsDir: '/etc/orbital-clusters/creds/remote-b',
  watch: { namespaces: ['orbital-evals'] }, maxUsdPerDay: 1,
};
const write = (content: unknown): string => {
  const p = path.join(dir, 'clusters.json');
  fs.writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};

describe('loadRemoteClusters', () => {
  test('without ORBITAL_CLUSTERS_PATH there are no remote clusters and no error (zero-config)', () => {
    expect(loadRemoteClusters({})).toEqual({ clusters: [] });
  });

  test('a valid file is parsed and normalized', () => {
    const p = write({ version: 1, clusters: [entry] });
    const out = loadRemoteClusters({ ORBITAL_CLUSTERS_PATH: p, ORBITAL_MAX_USD_PER_DAY: '3' });
    expect(out.error).toBeUndefined();
    expect(out.clusters).toHaveLength(1);
    expect(out.clusters[0]).toMatchObject({ name: 'remote-b', namespaces: ['orbital-evals'], maxUsdPerDay: 1, displayName: 'remote-b' });
  });

  test('the reserve rule uses ORBITAL_MAX_USD_PER_DAY', () => {
    const p = write({ version: 1, clusters: [{ ...entry, maxUsdPerDay: 3 }] });
    const out = loadRemoteClusters({ ORBITAL_CLUSTERS_PATH: p, ORBITAL_MAX_USD_PER_DAY: '3' });
    expect(out.clusters).toEqual([]);
    expect(out.error).toMatch(/reserve/);
    expect(loadRemoteClusters({ ORBITAL_CLUSTERS_PATH: p }).clusters).toHaveLength(1); // no global cap set
  });

  test.each([
    ['a missing file', () => path.join(dir, 'nope.json')],
    ['invalid JSON', () => write('{ not json SECRET-IN-FILE')],
    ['a schema error', () => write({ version: 1, clusters: [{ ...entry, token: 'SECRET-IN-FILE' }] })],
  ])('%s runs local-only with an error that never carries file contents', (_label, makePath) => {
    const out = loadRemoteClusters({ ORBITAL_CLUSTERS_PATH: makePath(), ORBITAL_MAX_USD_PER_DAY: '3' });
    expect(out.clusters).toEqual([]);
    expect(typeof out.error).toBe('string');
    expect(out.error).not.toContain('SECRET-IN-FILE');
    expect(out.error).not.toContain(dir);
  });
  test('NODE_TLS_REJECT_UNAUTHORIZED=0 would silently disable certificate verification, so remote clusters are refused', () => {
    const p = write({ version: 1, clusters: [entry] });
    for (const value of ['0', ' 0 ']) {
      const out = loadRemoteClusters({ ORBITAL_CLUSTERS_PATH: p, NODE_TLS_REJECT_UNAUTHORIZED: value });
      expect(out.clusters).toEqual([]);
      expect(out.error).toMatch(/NODE_TLS_REJECT_UNAUTHORIZED/);
    }
    expect(loadRemoteClusters({ ORBITAL_CLUSTERS_PATH: p, NODE_TLS_REJECT_UNAUTHORIZED: '1' }).clusters).toHaveLength(1);
    // with no remote clusters configured the variable is not this module's business
    expect(loadRemoteClusters({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toEqual({ clusters: [] });
  });
});
