import { afterEach, describe, expect, test, vi } from 'vitest';
import { KubeClusterReader, REMOTE_TIMEOUT_MESSAGE, RemoteReadTimeoutError, type ClusterApis } from './cluster-reader.js';
import type { ScopeSource } from './scope-resolver.js';

afterEach(() => vi.restoreAllMocks());

const scope: ScopeSource = {
  scope: async () => ({ mode: 'list', namespaces: ['apps'] }),
  inScope: async (ns: string) => ns === 'apps',
};

type Options = { middleware?: Array<{ pre: (ctx: unknown) => Promise<unknown> }> } | undefined;

/** An API server that never answers: the promise only settles when the request's AbortSignal fires (a real HTTP
 *  client behaves like this), or never if `ignoreAbort` (a client that cannot be aborted). */
function tarPit(opts: { ignoreAbort?: boolean; rejectAfterMs?: number } = {}) {
  const signals: AbortSignal[] = [];
  const call = vi.fn((_param: unknown, options?: Options) => new Promise<never>((_resolve, reject) => {
    const ctx = { setSignal: (s: AbortSignal) => signals.push(s) };
    void Promise.all((options?.middleware ?? []).map((m) => m.pre(ctx))).then(() => {
      const signal = signals.at(-1);
      if (opts.ignoreAbort || !signal) return;
      signal.addEventListener('abort', () => reject(new Error('This operation was aborted https://192.0.2.10:6443 Bearer abc.def.ghi')));
    });
    if (opts.rejectAfterMs !== undefined) setTimeout(() => reject(new Error('late failure 192.0.2.10')), opts.rejectAfterMs);
  }));
  return { call, signals };
}

function apisWith(listPod: ReturnType<typeof tarPit>['call'], readPod = listPod): ClusterApis {
  const ok = async () => ({ items: [] });
  return {
    core: { listNamespacedPod: listPod, listNamespacedService: ok, readNamespacedPod: readPod },
    apps: { listNamespacedDeployment: ok },
    rbac: {},
    networking: {},
  } as unknown as ClusterApis;
}

const limits = (over: Partial<{ timeoutMs: number; maxInFlight: number }> = {}) => ({ timeoutMs: 40, maxInFlight: 4, ...over });

describe('remote reads are bounded (a hostile server that never answers)', () => {
  test('inventory rejects with a RemoteReadTimeoutError at the deadline and aborts the request', async () => {
    const pit = tarPit();
    const reader = new KubeClusterReader(apisWith(pit.call), scope, 'remote-b', limits());
    const started = Date.now();
    await expect(reader.inventory('apps')).rejects.toBeInstanceOf(RemoteReadTimeoutError);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(pit.signals).toHaveLength(1);
    expect(pit.signals[0]!.aborted).toBe(true);
  });

  test('the timeout error is the fixed sentence and carries nothing from the hostile server', async () => {
    const reader = new KubeClusterReader(apisWith(tarPit({ ignoreAbort: true }).call), scope, 'remote-b', limits());
    const err = await reader.inventory('apps').catch((e: unknown) => e) as Error;
    expect(err.message).toBe(REMOTE_TIMEOUT_MESSAGE);
    expect(REMOTE_TIMEOUT_MESSAGE).toBe('The remote cluster did not answer in time.');
  });

  test('a client that cannot be aborted is still bounded by the deadline, and its late rejection is swallowed', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const pit = tarPit({ ignoreAbort: true, rejectAfterMs: 120 });
      const reader = new KubeClusterReader(apisWith(pit.call), scope, 'remote-b', limits());
      await expect(reader.inventory('apps')).rejects.toBeInstanceOf(RemoteReadTimeoutError);
      await new Promise((r) => setTimeout(r, 250));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('observe answers the fixed timeout state and logs a line without the error text', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reader = new KubeClusterReader(apisWith(tarPit().call), scope, 'remote-b', limits());
    const r = await reader.observe('k8s://apps/pods/p-1', {});
    expect(r).toEqual({ ref: 'k8s://apps/pods/p-1', state: 'error', facts: [REMOTE_TIMEOUT_MESSAGE], drift: [] });
    const logged = err.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain('remote-b');
    expect(logged).not.toContain('192.0.2.10');
    expect(logged).not.toContain('Bearer');
  });

  test('at most maxInFlight requests are open per cluster: a tar-pit cannot pile up sockets', async () => {
    const pit = tarPit({ ignoreAbort: true });
    const reader = new KubeClusterReader(apisWith(pit.call, pit.call), scope, 'remote-b', limits({ timeoutMs: 30, maxInFlight: 2 }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => reader.observe(`k8s://apps/pods/p-${i}`, {})));
    expect(results.every((r) => r.state === 'error' && r.facts[0] === REMOTE_TIMEOUT_MESSAGE)).toBe(true);
    expect(pit.call).toHaveBeenCalledTimes(2);
    // the deadline passed but the two stuck requests never settled: the cap still holds
    await new Promise((r) => setTimeout(r, 60));
    await reader.observe('k8s://apps/pods/p-6', {});
    expect(pit.call).toHaveBeenCalledTimes(2);
  });

  test('a timed-out request keeps its slot for holdAfterTimeoutMs even though the abort settled it (an aborted TLS connect keeps its socket), then frees it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const pit = tarPit();
    const reader = new KubeClusterReader(apisWith(pit.call, pit.call), scope, 'remote-b', { timeoutMs: 30, maxInFlight: 1, holdAfterTimeoutMs: 150 });
    await reader.observe('k8s://apps/pods/p-1', {}); // times out, abort settles it at once
    await reader.observe('k8s://apps/pods/p-2', {}); // slot still held: refused without a request
    expect(pit.call).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 200));
    await reader.observe('k8s://apps/pods/p-3', {}); // slot free again
    expect(pit.call).toHaveBeenCalledTimes(2);
  });

  test('a request that settles frees its slot', async () => {
    const readPod = vi.fn().mockResolvedValue({ metadata: { name: 'p' }, status: { phase: 'Running' } });
    const reader = new KubeClusterReader(apisWith(tarPit().call, readPod as never), scope, 'remote-b', limits({ maxInFlight: 1 }));
    for (let i = 0; i < 3; i++) expect((await reader.observe('k8s://apps/pods/p', {})).state).toBe('found');
    expect(readPod).toHaveBeenCalledTimes(3);
  });

  test('the header middleware the client already has is kept (options are appended, not replaced)', async () => {
    const readPod = vi.fn().mockResolvedValue({ metadata: { name: 'p' }, status: { phase: 'Running' } });
    await new KubeClusterReader(apisWith(tarPit().call, readPod as never), scope, 'remote-b', limits()).observe('k8s://apps/pods/p', {});
    expect(readPod.mock.calls[0]![1]).toMatchObject({ middlewareMergeStrategy: 'append' });
  });

  test('a local reader (no limits) is called exactly as before: no options argument', async () => {
    const readPod = vi.fn().mockResolvedValue({ metadata: { name: 'p' }, status: { phase: 'Running' } });
    await new KubeClusterReader(apisWith(tarPit().call, readPod as never), scope).observe('k8s://apps/pods/p', {});
    expect(readPod).toHaveBeenCalledWith({ name: 'p', namespace: 'apps' });
    expect(readPod.mock.calls[0]).toHaveLength(1);
  });
});
