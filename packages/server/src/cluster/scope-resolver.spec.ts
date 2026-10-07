import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import { containsWriteVerb, type WatchScope } from '@orbital/core';
import { ScopeResolver, staticNamespaceFromEnv, watchScopeFromEnv } from './scope-resolver.js';

const DEFAULT_EXCLUDE = ['kube-node-lease', 'kube-public', 'kube-system', 'orbital'];

function liveCore(names: Array<[string, string?]>) {
  return {
    listNamespace: vi.fn().mockResolvedValue({
      items: names.map(([name, phase]) => ({ metadata: { name }, status: { phase: phase ?? 'Active' } })),
    }),
  };
}

const ALL: WatchScope = { mode: 'all', namespaces: [], exclude: DEFAULT_EXCLUDE };

describe('ScopeResolver', () => {
  test('single and list scopes are static: listNamespace is never called', async () => {
    const core = liveCore([['x']]);
    const single = new ScopeResolver(core, { mode: 'single', namespaces: ['apps'], exclude: [] });
    const list = new ScopeResolver(core, { mode: 'list', namespaces: ['a', 'b'], exclude: [] });
    expect(await single.namespaces()).toEqual(['apps']);
    expect(await list.namespaces()).toEqual(['a', 'b']);
    expect(core.listNamespace).not.toHaveBeenCalled();
  });

  test('all mode resolves live namespaces minus the exclusions and Terminating ones', async () => {
    const core = liveCore([['kube-system'], ['orbital'], ['team-b'], ['team-a'], ['gone', 'Terminating']]);
    const resolver = new ScopeResolver(core, ALL);
    expect(await resolver.namespaces()).toEqual(['team-a', 'team-b']);
    expect(core.listNamespace).toHaveBeenCalledWith({});
  });

  test('selector mode passes the label selector to the namespace list', async () => {
    const core = liveCore([['team-a']]);
    const resolver = new ScopeResolver(core, { mode: 'selector', namespaces: [], selector: 'orbital-test=yes', exclude: [] });
    expect(await resolver.namespaces()).toEqual(['team-a']);
    expect(core.listNamespace).toHaveBeenCalledWith({ labelSelector: 'orbital-test=yes' });
  });

  test('the live list is cached for the TTL and refreshed after it', async () => {
    const core = liveCore([['team-a']]);
    let now = 1_000;
    const resolver = new ScopeResolver(core, ALL, { ttlMs: 60_000, now: () => now });
    await resolver.namespaces();
    now += 59_999;
    await resolver.namespaces();
    expect(core.listNamespace).toHaveBeenCalledTimes(1);
    now += 1;
    await resolver.namespaces();
    expect(core.listNamespace).toHaveBeenCalledTimes(2);
  });

  test('concurrent callers share one in-flight list', async () => {
    const core = liveCore([['team-a']]);
    const resolver = new ScopeResolver(core, ALL);
    await Promise.all([resolver.namespaces(), resolver.namespaces(), resolver.inScope('team-a')]);
    expect(core.listNamespace).toHaveBeenCalledTimes(1);
  });

  test('inScope is false for excluded, unknown and malformed names, true for a watched one', async () => {
    const resolver = new ScopeResolver(liveCore([['kube-system'], ['team-a']]), ALL);
    expect(await resolver.inScope('team-a')).toBe(true);
    expect(await resolver.inScope('kube-system')).toBe(false);
    expect(await resolver.inScope('nope')).toBe(false);
    expect(await resolver.inScope('Bad Name; id')).toBe(false);
  });

  test('a failed list is not cached: the next call retries', async () => {
    const core = { listNamespace: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ items: [{ metadata: { name: 'team-a' } }] }) };
    const resolver = new ScopeResolver(core, ALL);
    await expect(resolver.namespaces()).rejects.toThrow('boom');
    expect(await resolver.namespaces()).toEqual(['team-a']);
  });

  test('scope() reports the mode and the resolved namespaces', async () => {
    const resolver = new ScopeResolver(liveCore([['team-a']]), ALL);
    expect(await resolver.scope()).toEqual({ mode: 'all', namespaces: ['team-a'] });
  });

  test('PP11: the source only calls read-style Kubernetes methods', () => {
    const src = readFileSync(new URL('./scope-resolver.ts', import.meta.url), 'utf8');
    const methods = [...src.matchAll(/\bcore\.(\w+)\(/g)].map((m) => m[1]!);
    expect(methods).toEqual(['listNamespace']);
    for (const m of methods) expect(containsWriteVerb(m)).toBe(false);
  });
});

describe('watchScopeFromEnv', () => {
  test('parses the scope env the chart renders', () => {
    expect(watchScopeFromEnv({ ORBITAL_WATCH_MODE: 'all', ORBITAL_WATCH_EXCLUDE: 'kube-system' })).toEqual({
      mode: 'all', namespaces: [], exclude: ['kube-system'],
    });
    expect(watchScopeFromEnv({ ORBITAL_WATCH_NAMESPACE: 'apps' })).toEqual({ mode: 'single', namespaces: ['apps'], exclude: [] });
  });

  test('no scope env falls back to the single namespace "default" with one warning, never to a hardcoded "apps"', () => {
    const warn = vi.fn();
    const scope = watchScopeFromEnv({}, warn);
    expect(scope).toEqual({ mode: 'single', namespaces: ['default'], exclude: [] });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('local dev only');
  });

  test('an invalid scope env also falls back (the server must start to show the problem)', () => {
    const warn = vi.fn();
    expect(watchScopeFromEnv({ ORBITAL_WATCH_MODE: 'bogus' }, warn).namespaces).toEqual(['default']);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('staticNamespaceFromEnv', () => {
  test('is the namespace when the scope is one fixed namespace (single, or a list of one)', () => {
    expect(staticNamespaceFromEnv({ ORBITAL_WATCH_NAMESPACE: 'apps' })).toBe('apps');
    expect(staticNamespaceFromEnv({ ORBITAL_WATCH_MODE: 'list', ORBITAL_WATCH_NAMESPACES: 'team-a' })).toBe('team-a');
  });

  test('is null for all, selector, a longer list, no env and invalid env (and never warns)', () => {
    expect(staticNamespaceFromEnv({ ORBITAL_WATCH_MODE: 'all' })).toBeNull();
    expect(staticNamespaceFromEnv({ ORBITAL_WATCH_MODE: 'selector', ORBITAL_WATCH_SELECTOR: 'a=b' })).toBeNull();
    expect(staticNamespaceFromEnv({ ORBITAL_WATCH_MODE: 'list', ORBITAL_WATCH_NAMESPACES: 'a,b' })).toBeNull();
    expect(staticNamespaceFromEnv({})).toBeNull();
    expect(staticNamespaceFromEnv({ ORBITAL_WATCH_MODE: 'bogus' })).toBeNull();
  });
});
