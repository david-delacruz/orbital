import { describe, expect, it } from 'vitest';
import {
  K8S_NAMESPACE_RE,
  formatScope,
  isMultiNamespace,
  parseWatchScopeEnv,
  resolveNamespaces,
  type WatchScope,
} from './watch-scope.js';

describe('parseWatchScopeEnv', () => {
  it('(a) legacy ORBITAL_WATCH_NAMESPACE is a single-namespace scope', () => {
    expect(parseWatchScopeEnv({ ORBITAL_WATCH_NAMESPACE: 'apps' })).toEqual({
      mode: 'single', namespaces: ['apps'], exclude: [],
    });
  });

  it('(b) all mode with a sorted exclude list', () => {
    expect(
      parseWatchScopeEnv({
        ORBITAL_WATCH_MODE: 'all',
        ORBITAL_WATCH_EXCLUDE: 'orbital,kube-system,kube-public,kube-node-lease',
      }),
    ).toEqual({
      mode: 'all', namespaces: [], exclude: ['kube-node-lease', 'kube-public', 'kube-system', 'orbital'],
    });
  });

  it('(c) list mode sorts and de-duplicates', () => {
    expect(parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'list', ORBITAL_WATCH_NAMESPACES: 'b,a,a' })).toEqual({
      mode: 'list', namespaces: ['a', 'b'], exclude: [],
    });
  });

  it('(d) selector mode keeps the selector string', () => {
    expect(
      parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'selector', ORBITAL_WATCH_SELECTOR: 'team=x,tier=web' }),
    ).toEqual({ mode: 'selector', namespaces: [], selector: 'team=x,tier=web', exclude: [] });
  });

  it('(e) throws when no watch scope is configured', () => {
    expect(() => parseWatchScopeEnv({})).toThrow(/no watch scope configured/);
  });

  it('(f) throws on invalid namespace names and on list mode with no namespaces', () => {
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_NAMESPACE: 'Apps' })).toThrow(/invalid namespace/);
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_NAMESPACE: 'a'.repeat(64) })).toThrow(/invalid namespace/);
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'list', ORBITAL_WATCH_NAMESPACES: 'ok,Bad' })).toThrow(/invalid namespace/);
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'list', ORBITAL_WATCH_NAMESPACES: '' })).toThrow(/ORBITAL_WATCH_NAMESPACES/);
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'all', ORBITAL_WATCH_EXCLUDE: 'NOPE' })).toThrow(/invalid namespace/);
  });

  it('(g) throws on an empty or malformed selector', () => {
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'selector', ORBITAL_WATCH_SELECTOR: '' })).toThrow(/ORBITAL_WATCH_SELECTOR/);
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'selector' })).toThrow(/ORBITAL_WATCH_SELECTOR/);
    for (const bad of ['team', 'team!=x', 'a=b,', 'a=b c', 'a in (b)']) {
      expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'selector', ORBITAL_WATCH_SELECTOR: bad })).toThrow(/ORBITAL_WATCH_SELECTOR/);
    }
  });

  it('(h) an explicit ORBITAL_WATCH_MODE wins over a stale ORBITAL_WATCH_NAMESPACE', () => {
    expect(
      parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'all', ORBITAL_WATCH_NAMESPACE: 'apps' }),
    ).toEqual({ mode: 'all', namespaces: [], exclude: [] });
  });

  it('rejects an unknown mode', () => {
    expect(() => parseWatchScopeEnv({ ORBITAL_WATCH_MODE: 'everything' })).toThrow(/ORBITAL_WATCH_MODE/);
  });
});

describe('resolveNamespaces', () => {
  const live = [
    { name: 'team-b' }, { name: 'team-a' }, { name: 'team-a' },
    { name: 'kube-system' }, { name: 'gone', phase: 'Terminating' }, { name: 'Bad_Name' },
  ];

  it('single and list return the configured namespaces and ignore the live list', () => {
    expect(resolveNamespaces({ mode: 'single', namespaces: ['apps'], exclude: [] }, live)).toEqual(['apps']);
    expect(resolveNamespaces({ mode: 'list', namespaces: ['a', 'b'], exclude: [] }, [])).toEqual(['a', 'b']);
  });

  it('all and selector filter Terminating, excluded and invalid names; sorted and unique', () => {
    const scope: WatchScope = { mode: 'all', namespaces: [], exclude: ['kube-system'] };
    expect(resolveNamespaces(scope, live)).toEqual(['team-a', 'team-b']);
    expect(resolveNamespaces({ ...scope, mode: 'selector', selector: 'x=y' }, live)).toEqual(['team-a', 'team-b']);
  });

  it('all with no live list resolves to nothing', () => {
    expect(resolveNamespaces({ mode: 'all', namespaces: [], exclude: [] })).toEqual([]);
  });

  // PP3: exclusion soundness and completeness over every subset of the universe x flags.
  it('PP3: never returns an excluded name and returns every non-excluded one (512 combinations)', () => {
    const universe = ['kube-system', 'kube-public', 'kube-node-lease', 'orbital', 'team-a', 'team-b', 'local-path-storage'];
    const system = ['kube-system', 'kube-public', 'kube-node-lease'];
    let combos = 0;
    for (let mask = 0; mask < 1 << universe.length; mask++) {
      const present = universe.filter((_, i) => (mask >> i) & 1);
      for (const includeSystem of [false, true]) {
        for (const includeRelease of [false, true]) {
          const exclude = [...(includeSystem ? [] : system), ...(includeRelease ? [] : ['orbital'])];
          const got = resolveNamespaces(
            { mode: 'all', namespaces: [], exclude },
            present.map((name) => ({ name, phase: 'Active' })),
          );
          for (const name of got) expect(exclude).not.toContain(name);
          expect(got).toEqual(present.filter((n) => !exclude.includes(n)).sort());
          combos++;
        }
      }
    }
    expect(combos).toBe(128 * 4);
  });
});

describe('isMultiNamespace / formatScope / K8S_NAMESPACE_RE', () => {
  it('only the legacy single mode is not multi', () => {
    expect(isMultiNamespace({ mode: 'single', namespaces: ['a'], exclude: [] })).toBe(false);
    for (const mode of ['list', 'selector', 'all'] as const) {
      expect(isMultiNamespace({ mode, namespaces: [], exclude: [] })).toBe(true);
    }
  });

  it('formats a scope for logs', () => {
    expect(formatScope({ mode: 'all', namespaces: [], exclude: ['a', 'b'] })).toBe('mode=all exclude=a,b');
    expect(formatScope({ mode: 'single', namespaces: ['apps'], exclude: [] })).toBe('mode=single namespaces=apps');
    expect(formatScope({ mode: 'selector', namespaces: [], selector: 'x=y', exclude: [] })).toBe('mode=selector selector=x=y');
    expect(formatScope({ mode: 'list', namespaces: ['a', 'b'], exclude: [] })).toBe('mode=list namespaces=a,b');
  });

  it('matches the DNS label rule', () => {
    expect(K8S_NAMESPACE_RE.test('team-a')).toBe(true);
    expect(K8S_NAMESPACE_RE.test('-a')).toBe(false);
    expect(K8S_NAMESPACE_RE.test('a'.repeat(63))).toBe(true);
    expect(K8S_NAMESPACE_RE.test('a'.repeat(64))).toBe(false);
  });
});
