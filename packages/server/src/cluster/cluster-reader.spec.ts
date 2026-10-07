import { describe, test, expect, vi } from 'vitest';
import { KubeClusterReader, NamespaceOutOfScopeError, parseEvidenceRef, type ClusterApis } from './cluster-reader.js';
import type { ScopeSource } from './scope-resolver.js';

function scopeOf(...namespaces: string[]): ScopeSource {
  return {
    scope: async () => ({ mode: 'list', namespaces }),
    inScope: async (ns: string) => namespaces.includes(ns),
  };
}

function notFound(): Error {
  return Object.assign(new Error('not found'), { code: 404 });
}

function pod(name: string, over: Record<string, unknown> = {}) {
  return {
    metadata: { name, namespace: 'apps', ownerReferences: [{ kind: 'ReplicaSet', name: 'finance-web-5b88874bd' }], creationTimestamp: new Date('2026-10-02T09:00:00Z') },
    spec: { nodeName: 'node-1', containers: [{ name: 'web', image: 'finance-web:1' }] },
    status: {
      phase: 'Running',
      containerStatuses: [{ name: 'web', ready: true, restartCount: 0, state: { running: {} } }],
    },
    ...over,
  };
}

function makeApis(over: Partial<Record<keyof ClusterApis, unknown>> = {}): ClusterApis {
  const base = {
    core: {
      listNamespacedPod: vi.fn().mockResolvedValue({ items: [pod('finance-web-5b88874bd-5gv5x')] }),
      readNamespacedPod: vi.fn().mockResolvedValue(pod('finance-web-5b88874bd-5gv5x')),
      listNamespacedService: vi.fn().mockResolvedValue({
        items: [
          { metadata: { name: 'web' }, spec: { type: 'NodePort', ports: [{ port: 80, nodePort: 30080, protocol: 'TCP' }] } },
          { metadata: { name: 'db' }, spec: { type: 'ClusterIP', ports: [{ port: 5432, protocol: 'TCP' }] } },
        ],
      }),
      readNamespacedService: vi.fn().mockResolvedValue({ metadata: { name: 'web' }, spec: { type: 'NodePort', ports: [] } }),
    },
    apps: {
      listNamespacedDeployment: vi.fn().mockResolvedValue({
        items: [{ metadata: { name: 'finance-web' }, spec: { replicas: 2, template: { spec: { containers: [{ image: 'finance-web:1' }] } } }, status: { readyReplicas: 1, availableReplicas: 1 } }],
      }),
      readNamespacedDeployment: vi.fn().mockResolvedValue({ metadata: { name: 'finance-web' }, spec: { replicas: 2 }, status: { readyReplicas: 2 } }),
    },
    rbac: {
      readNamespacedRoleBinding: vi.fn().mockResolvedValue({
        metadata: { name: 'orbit-workloads' },
        roleRef: { kind: 'Role', name: 'orbit-workloads' },
        subjects: [{ kind: 'ServiceAccount', name: 'orbit-workloads', namespace: 'orbital' }],
      }),
      listNamespacedRoleBinding: vi.fn().mockResolvedValue({ items: [{}, {}] }),
      readNamespacedRole: vi.fn().mockResolvedValue({ metadata: { name: 'r' }, rules: [{}, {}, {}] }),
    },
    networking: {
      listNamespacedNetworkPolicy: vi.fn().mockResolvedValue({ items: [] }),
      readNamespacedNetworkPolicy: vi.fn().mockResolvedValue({ metadata: { name: 'np' } }),
    },
  };
  return { ...base, ...over } as unknown as ClusterApis;
}

describe('parseEvidenceRef', () => {
  test('accepts a plain ref in the watched namespace', () => {
    expect(parseEvidenceRef('k8s://apps/pods/p-1', (ns) => ns === 'apps')).toEqual({ namespace: 'apps', kind: 'pods', name: 'p-1' });
  });

  test.each([
    ['k8s://other/pods/p', 'a namespace other than the watched one'],
    ['k8s://apps/secrets/db', 'a kind outside the fixed table (Secrets must never be read)'],
    ['k8s://apps/pods/x; id', 'a name that is not a plain Kubernetes name'],
    ['k8s://apps/pods/../../etc', 'a path traversal'],
    ['https://apps/pods/p', 'a non-k8s scheme'],
    ['k8s://apps/pods', 'a missing name'],
  ])('rejects %s (%s)', (ref) => {
    expect(parseEvidenceRef(ref, (ns) => ns === 'apps')).toBeUndefined();
  });
});

describe('KubeClusterReader.inventory', () => {
  test('summarises pods, deployments and services without leaking specs, env or annotations', async () => {
    const reader = new KubeClusterReader(makeApis(), scopeOf('apps'));
    const inv = await reader.inventory();

    expect(inv.namespace).toBe('apps');
    expect(inv.pods).toEqual([
      expect.objectContaining({ name: 'finance-web-5b88874bd-5gv5x', phase: 'Running', ready: '1/1', restarts: 0, workload: 'finance-web', node: 'node-1' }),
    ]);
    expect(inv.pods[0].problem).toBeUndefined();
    expect(inv.deployments[0]).toEqual(expect.objectContaining({ name: 'finance-web', desired: 2, ready: 1 }));
    expect(inv.deployments[0].problem).toMatch(/1 of 2/);
    expect(inv.services.map((s) => [s.name, s.type, s.exposed])).toEqual([
      ['web', 'NodePort', true],
      ['db', 'ClusterIP', false],
    ]);
    expect(JSON.stringify(inv)).not.toMatch(/annotations|env|secret/i);
  });

  test('flags a crash-looping or unready pod with the reason', async () => {
    const crashing = pod('p-crash', {
      status: {
        phase: 'Running',
        containerStatuses: [{ name: 'web', ready: false, restartCount: 9, state: { waiting: { reason: 'CrashLoopBackOff' } } }],
      },
    });
    const reader = new KubeClusterReader(
      makeApis({ core: { ...makeApis().core, listNamespacedPod: vi.fn().mockResolvedValue({ items: [crashing] }) } }),
      scopeOf('apps'),
    );
    const inv = await reader.inventory();
    expect(inv.pods[0].problem).toBe('CrashLoopBackOff');
    expect(inv.pods[0].restarts).toBe(9);
  });
});

describe('KubeClusterReader.inventory: job pods', () => {
  const jobPod = (name: string, owner: string, phase: string, over: Record<string, unknown> = {}) =>
    pod(name, {
      metadata: { name, namespace: 'apps', ownerReferences: [{ kind: 'Job', name: owner }], creationTimestamp: new Date('2026-10-06T03:15:00Z') },
      status: { phase, containerStatuses: [{ name: 'c', ready: false, restartCount: 0, state: { terminated: { reason: phase === 'Succeeded' ? 'Completed' : 'Error' } } }] },
      ...over,
    });

  async function inventoryOf(items: unknown[]) {
    const apis = makeApis();
    (apis.core.listNamespacedPod as ReturnType<typeof vi.fn>).mockResolvedValue({ items });
    return new KubeClusterReader(apis, scopeOf('apps')).inventory();
  }

  test('a pod owned by a Job reports the kind and the CronJob name, without the schedule timestamp', async () => {
    const inv = await inventoryOf([jobPod('aicraft-wiki-auto-publish-29854590-qhnt', 'aicraft-wiki-auto-publish-29854590', 'Succeeded')]);
    expect(inv.pods[0].ownerKind).toBe('Job');
    expect(inv.pods[0].workload).toBe('aicraft-wiki-auto-publish');
  });

  test('a completed job pod is not a problem, and a failed one is', async () => {
    const inv = await inventoryOf([
      jobPod('ok-29854590-aaaaa', 'ok-29854590', 'Succeeded'),
      jobPod('bad-29854590-bbbbb', 'bad-29854590', 'Failed'),
    ]);
    expect(inv.pods.find((p) => p.name.startsWith('ok'))!.problem).toBeUndefined();
    expect(inv.pods.find((p) => p.name.startsWith('bad'))!.problem).toBe('Error');
  });

  test('a Deployment pod keeps ownerKind ReplicaSet and its deployment name', async () => {
    const inv = await new KubeClusterReader(makeApis(), scopeOf('apps')).inventory();
    expect(inv.pods[0].ownerKind).toBe('ReplicaSet');
    expect(inv.pods[0].workload).toBe('finance-web');
  });
});

describe('KubeClusterReader.observe', () => {
  test('pod still present: reports live facts and drift from the saved snapshot', async () => {
    const reader = new KubeClusterReader(makeApis(), scopeOf('apps'));
    const r = await reader.observe('k8s://apps/pods/finance-web-5b88874bd-5gv5x', {
      phase: 'Pending',
      containerStatuses: [{ restartCount: 3 }],
    });
    expect(r.state).toBe('found');
    expect(r.facts).toEqual(expect.arrayContaining(['phase Running', 'ready 1/1', 'restarts 0']));
    expect(r.drift).toEqual(expect.arrayContaining(['phase was Pending when the agent looked, now Running', 'restarts were 3, now 0']));
  });

  test('pod gone: not-found with a plain explanation', async () => {
    const apis = makeApis();
    (apis.core.readNamespacedPod as ReturnType<typeof vi.fn>).mockRejectedValue(notFound());
    const r = await new KubeClusterReader(apis, scopeOf('apps')).observe('k8s://apps/pods/old-pod', {});
    expect(r.state).toBe('not-found');
    expect(r.drift[0]).toMatch(/no longer exists/);
  });

  test('namespace-wide services: compares the live count with what the agent saved', async () => {
    const r = await new KubeClusterReader(makeApis(), scopeOf('apps')).observe('k8s://apps/services/namespace-wide', { services: [] });
    expect(r.state).toBe('found');
    expect(r.facts).toEqual(expect.arrayContaining(['2 services', '1 NodePort', '1 ClusterIP']));
    expect(r.drift).toEqual(['agent saved 0 services, live has 2']);
  });

  test('rolebinding removed since the verdict: a fix is visible as not-found', async () => {
    const apis = makeApis();
    (apis.rbac.readNamespacedRoleBinding as ReturnType<typeof vi.fn>).mockRejectedValue(notFound());
    const r = await new KubeClusterReader(apis, scopeOf('apps')).observe('k8s://apps/rolebindings/orbit-workloads', {});
    expect(r.state).toBe('not-found');
    expect(r.drift[0]).toMatch(/no longer exists/);
  });

  test('rolebinding present: shows what it grants', async () => {
    const r = await new KubeClusterReader(makeApis(), scopeOf('apps')).observe('k8s://apps/rolebindings/orbit-workloads', {});
    expect(r.facts).toEqual(expect.arrayContaining(['grants Role/orbit-workloads', 'to ServiceAccount orbital/orbit-workloads']));
  });

  test('an unsafe or unsupported ref never reaches the cluster', async () => {
    const apis = makeApis();
    const reader = new KubeClusterReader(apis, scopeOf('apps'));
    const r = await reader.observe('k8s://apps/secrets/db', {});
    expect(r.state).toBe('unsupported');
    expect(apis.core.readNamespacedPod).not.toHaveBeenCalled();
    expect(apis.core.listNamespacedService).not.toHaveBeenCalled();
  });

  test('other API failures become an error state without leaking the message', async () => {
    const apis = makeApis();
    (apis.core.readNamespacedPod as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('connect ECONNREFUSED 10.43.0.1:443 token=abc'));
    const r = await new KubeClusterReader(apis, scopeOf('apps')).observe('k8s://apps/pods/p', {});
    expect(r.state).toBe('error');
    expect(JSON.stringify(r)).not.toContain('token=abc');
  });

  test('the reader only ever calls get/list style methods (write-verb denylist)', () => {
    const src = KubeClusterReader.toString();
    const calls = [...src.matchAll(/this\.apis\.(\w+)\.(\w+)\(/g)].map((m) => m[2]);
    expect(calls.length).toBeGreaterThan(5);
    for (const method of calls) expect(method).toMatch(/^(read|list)/);
  });
});

describe('KubeClusterReader across namespaces (ADR 0011)', () => {
  test('inventory(namespace) lists in that namespace', async () => {
    const apis = makeApis();
    const inv = await new KubeClusterReader(apis, scopeOf('team-a', 'team-b')).inventory('team-b');
    expect(inv.namespace).toBe('team-b');
    expect(apis.core.listNamespacedPod).toHaveBeenCalledWith({ namespace: 'team-b' });
    expect(apis.apps.listNamespacedDeployment).toHaveBeenCalledWith({ namespace: 'team-b' });
  });

  test('inventory() with no argument uses the first resolved namespace', async () => {
    const apis = makeApis();
    const inv = await new KubeClusterReader(apis, scopeOf('team-a', 'team-b')).inventory();
    expect(inv.namespace).toBe('team-a');
    expect(apis.core.listNamespacedPod).toHaveBeenCalledWith({ namespace: 'team-a' });
  });

  test('inventory of a namespace outside the scope throws NamespaceOutOfScopeError and calls nothing', async () => {
    const apis = makeApis();
    await expect(new KubeClusterReader(apis, scopeOf('team-a')).inventory('kube-system')).rejects.toBeInstanceOf(NamespaceOutOfScopeError);
    expect(apis.core.listNamespacedPod).not.toHaveBeenCalled();
  });

  test('inventory with an empty scope throws NamespaceOutOfScopeError (E1)', async () => {
    const apis = makeApis();
    await expect(new KubeClusterReader(apis, scopeOf()).inventory()).rejects.toBeInstanceOf(NamespaceOutOfScopeError);
    expect(apis.core.listNamespacedPod).not.toHaveBeenCalled();
  });

  test('scope() delegates to the resolver', async () => {
    expect(await new KubeClusterReader(makeApis(), scopeOf('a', 'b')).scope()).toEqual({ mode: 'list', namespaces: ['a', 'b'] });
  });

  test('observe of a ref in another watched namespace is read in that namespace', async () => {
    const apis = makeApis();
    const r = await new KubeClusterReader(apis, scopeOf('team-a', 'team-b')).observe('k8s://team-b/pods/p-1', {});
    expect(r.state).toBe('found');
    expect(apis.core.readNamespacedPod).toHaveBeenCalledWith({ name: 'p-1', namespace: 'team-b' });
  });

  test('observe of a ref outside the scope is unsupported and never reaches the cluster', async () => {
    const apis = makeApis();
    const r = await new KubeClusterReader(apis, scopeOf('team-a')).observe('k8s://kube-system/pods/x', {});
    expect(r).toEqual({ ref: 'k8s://kube-system/pods/x', state: 'unsupported', facts: [], drift: [] });
    expect(apis.core.readNamespacedPod).not.toHaveBeenCalled();
  });
});
