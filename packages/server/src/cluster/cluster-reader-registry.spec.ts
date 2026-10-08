import { describe, expect, test, vi } from 'vitest';
import { containsWriteVerb } from '@orbital/core';
import type { RemoteClusterConfig } from '@orbital/core';
import {
  ClusterReaderRegistry, UnknownClusterError,
} from './cluster-reader-registry.js';
import { NamespaceOutOfScopeError, type ClusterApis, type ClusterReader } from './cluster-reader.js';

const remoteCfg = (over: Partial<RemoteClusterConfig> = {}): RemoteClusterConfig => ({
  name: 'remote-b', displayName: 'remote-b', server: 'https://192.0.2.10:6443', credentialsDir: '/etc/orbital-clusters/creds/remote-b',
  namespaces: ['b', 'b2'], scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3600000, ...over,
});

function fakeApis() {
  const core = {
    listNamespacedPod: vi.fn().mockResolvedValue({ items: [] }),
    readNamespacedPod: vi.fn().mockResolvedValue({ metadata: { name: 'p' }, status: { phase: 'Running' }, spec: { containers: [{}] } }),
    listNamespacedService: vi.fn().mockResolvedValue({ items: [] }),
  };
  const apps = { listNamespacedDeployment: vi.fn().mockResolvedValue({ items: [] }) };
  return { apis: { core, apps, rbac: {}, networking: {} } as unknown as ClusterApis, core, apps };
}

function localReader(): ClusterReader & { inventory: ReturnType<typeof vi.fn>; observe: ReturnType<typeof vi.fn> } {
  return {
    scope: vi.fn().mockResolvedValue({ mode: 'single', namespaces: ['apps'] }),
    inventory: vi.fn().mockResolvedValue({ namespace: 'apps', fetchedAt: 'x', pods: [], deployments: [], services: [] }),
    observe: vi.fn().mockResolvedValue({ ref: 'r', state: 'found', facts: [], drift: [] }),
  };
}

describe('ClusterReaderRegistry', () => {
  test('local (and an absent id) use the local reader and never build remote apis', async () => {
    const factory = vi.fn();
    const local = localReader();
    const reg = new ClusterReaderRegistry(local, [remoteCfg()], factory);
    await reg.reader(undefined).inventory('apps');
    await reg.reader('local').inventory('apps');
    expect(local.inventory).toHaveBeenCalledTimes(2);
    expect(factory).not.toHaveBeenCalled();
  });

  test('a remote reader builds its apis once, lazily, and lists only its own namespaces', async () => {
    const { apis, core } = fakeApis();
    const factory = vi.fn().mockReturnValue(apis);
    const reg = new ClusterReaderRegistry(localReader(), [remoteCfg()], factory);
    expect(factory).not.toHaveBeenCalled();
    await reg.reader('remote-b').inventory('b');
    await reg.reader('remote-b').inventory('b2');
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory.mock.calls[0]![0].name).toBe('remote-b');
    expect(core.listNamespacedPod.mock.calls.map((c) => c[0])).toEqual([{ namespace: 'b' }, { namespace: 'b2' }]);
  });

  test('a remote inventory defaults to the first watched namespace and refuses any other, with zero API calls', async () => {
    const { apis, core } = fakeApis();
    const reg = new ClusterReaderRegistry(localReader(), [remoteCfg()], () => apis);
    await reg.reader('remote-b').inventory();
    expect(core.listNamespacedPod).toHaveBeenCalledWith({ namespace: 'b' }, expect.objectContaining({ middlewareMergeStrategy: 'append' }));
    core.listNamespacedPod.mockClear();
    await expect(reg.reader('remote-b').inventory('zzz')).rejects.toBeInstanceOf(NamespaceOutOfScopeError);
    await expect(reg.reader('remote-b').inventory('apps')).rejects.toBeInstanceOf(NamespaceOutOfScopeError);
    expect(core.listNamespacedPod).not.toHaveBeenCalled();
  });

  test('an unknown cluster id throws UnknownClusterError', () => {
    const reg = new ClusterReaderRegistry(localReader(), [remoteCfg()], () => fakeApis().apis);
    expect(() => reg.reader('nope')).toThrow(UnknownClusterError);
    expect(reg.has('remote-b')).toBe(true);
    expect(reg.has('nope')).toBe(false);
  });

  test('observe: a ref in another namespace than the cluster watches is unsupported with zero API calls', async () => {
    const { apis, core } = fakeApis();
    const reg = new ClusterReaderRegistry(localReader(), [remoteCfg()], () => apis);
    expect((await reg.reader('remote-b').observe('k8s://other/pods/p', {})).state).toBe('unsupported');
    expect((await reg.reader('remote-b').observe('k8s://apps/pods/p', {})).state).toBe('unsupported'); // the LOCAL namespace
    expect(core.readNamespacedPod).not.toHaveBeenCalled();
    expect((await reg.reader('remote-b').observe('k8s://b2/pods/p', {})).state).toBe('found');
    expect(core.readNamespacedPod).toHaveBeenCalledWith({ name: 'p', namespace: 'b2' }, expect.objectContaining({ middlewareMergeStrategy: 'append' }));
  });

  test('a failing remote read is logged as a fixed line (no error text) and answered as error', async () => {
    const { apis, core } = fakeApis();
    core.readNamespacedPod.mockRejectedValue(new Error('connect ECONNREFUSED 192.0.2.10:6443 Bearer abc.def.ghi'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reg = new ClusterReaderRegistry(localReader(), [remoteCfg()], () => apis);
    expect((await reg.reader('remote-b').observe('k8s://b/pods/p', {})).state).toBe('error');
    const logged = spy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).not.toContain('192.0.2.10');
    expect(logged).not.toContain('abc.def.ghi');
    spy.mockRestore();
  });

  test('read-only surface: the registry methods and every API method the remote path calls are get/list/read', async () => {
    const methods = Object.getOwnPropertyNames(ClusterReaderRegistry.prototype).filter((m) => m !== 'constructor');
    for (const m of methods) expect(containsWriteVerb(m)).toBe(false);
    const { apis, core, apps } = fakeApis();
    const reg = new ClusterReaderRegistry(localReader(), [remoteCfg()], () => apis);
    await reg.reader('remote-b').inventory('b');
    await reg.reader('remote-b').observe('k8s://b/pods/p', {});
    const called = [...Object.entries(core), ...Object.entries(apps)]
      .filter(([, fn]) => (fn as ReturnType<typeof vi.fn>).mock.calls.length > 0).map(([n]) => n);
    expect(called.length).toBeGreaterThan(0);
    for (const n of called) expect(n).toMatch(/^(list|read)/);
  });

  test('a remote reader waits at most the cluster probe timeout for an API server that never answers', async () => {
    const hang = vi.fn(() => new Promise<never>(() => {}));
    const apis = { core: { listNamespacedPod: hang, listNamespacedService: hang }, apps: { listNamespacedDeployment: hang }, rbac: {}, networking: {} } as unknown as ClusterApis;
    const reg = new ClusterReaderRegistry(localReader(), [remoteCfg({ probeTimeoutMs: 40 })], () => apis);
    const started = Date.now();
    await expect(reg.reader('remote-b').inventory('b')).rejects.toMatchObject({ name: 'RemoteReadTimeoutError' });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
