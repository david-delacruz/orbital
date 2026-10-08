import type { ResolvedScope, ScopeSource } from './scope-resolver.js';
import { AppsV1Api, CoreV1Api, KubeConfig, NetworkingV1Api, RbacAuthorizationV1Api, Observable, type ObservableMiddleware, type RequestContext } from '@kubernetes/client-node';

/** Read-only view of the watched namespaces (see docs/decisions/0007). Every method here is a
 *  `get` or `list`; the spec enumerates this class against a write-verb denylist. */

export interface ClusterApis {
  core: CoreV1Api;
  apps: AppsV1Api;
  rbac: RbacAuthorizationV1Api;
  networking: NetworkingV1Api;
}

/** The in-cluster apis (default), or those of an injected `KubeConfig` (a remote cluster, ADR 0013). An injected
 *  config is used as is: `loadFromDefault` is never called for it, so it cannot fall back to the pod's own
 *  ServiceAccount. */
export function createClusterApis(injected?: KubeConfig): ClusterApis {
  let kc = injected;
  if (!kc) {
    kc = new KubeConfig();
    kc.loadFromDefault();
  }
  return {
    core: kc.makeApiClient(CoreV1Api),
    apps: kc.makeApiClient(AppsV1Api),
    rbac: kc.makeApiClient(RbacAuthorizationV1Api),
    networking: kc.makeApiClient(NetworkingV1Api),
  };
}

export interface PodInfo {
  name: string;
  phase: string;
  ready: string;
  restarts: number;
  workload?: string;
  /** What owns the pod (ReplicaSet, StatefulSet, Job, ...). Job-owned pods are runs of a CronJob
   *  or one-off Job, which finish by design and must not be read as unhealthy. */
  ownerKind?: string;
  node?: string;
  image?: string;
  startedAt?: string;
  /** Short reason this pod needs attention; absent when healthy. */
  problem?: string;
}

export interface DeploymentInfo {
  name: string;
  desired: number;
  ready: number;
  image?: string;
  problem?: string;
}

export interface ServiceInfo {
  name: string;
  type: string;
  ports: string[];
  /** True for NodePort and LoadBalancer: reachable from outside the cluster network. */
  exposed: boolean;
}

export interface Inventory {
  namespace: string;
  fetchedAt: string;
  pods: PodInfo[];
  deployments: DeploymentInfo[];
  services: ServiceInfo[];
}

export interface LiveObservation {
  ref: string;
  state: 'found' | 'not-found' | 'unsupported' | 'error';
  facts: string[];
  /** Differences between what the agent saved and what the cluster says now. */
  drift: string[];
}

/** Thrown when a namespace outside the watch scope is requested; the controller answers 400. */
export class NamespaceOutOfScopeError extends Error {
  constructor() {
    super('namespace-out-of-scope');
    this.name = 'NamespaceOutOfScopeError';
  }
}

/** Fixed text for a remote read that did not finish: the hostile or broken server's own words never reach a client. */
export const REMOTE_TIMEOUT_MESSAGE = 'The remote cluster did not answer in time.';

/** A remote read hit its deadline, or the cluster already has `maxInFlight` reads open. The controller answers 504. */
export class RemoteReadTimeoutError extends Error {
  constructor() {
    super(REMOTE_TIMEOUT_MESSAGE);
    this.name = 'RemoteReadTimeoutError';
  }
}

/** Bounds on reads from a remote cluster (the API server is not trusted to answer): each request has a deadline
 *  and an AbortSignal, and at most `maxInFlight` requests are open at once per cluster. */
export interface RemoteReadLimits {
  timeoutMs: number;
  maxInFlight: number;
  /** How long a timed-out request keeps its slot after it settles (default: undici's 10 s connect timeout). */
  holdAfterTimeoutMs?: number;
}

const SOCKET_HOLD_AFTER_TIMEOUT_MS = 10_000;

/** Per-call options the client-node API accepts: a middleware that puts the AbortSignal on the request
 *  (`RequestContext.setSignal`), so the abort reaches the socket. client-node 2.0 wants an Observable here; it
 *  exports its own minimal `Observable` (a wrapper around a Promise), so no rxjs and no new dependency. Appended:
 *  the client's own User-Agent middleware stays. */
function abortOptions(signal: AbortSignal) {
  const middleware: ObservableMiddleware = {
    pre: (ctx: RequestContext) => {
      ctx.setSignal(signal);
      return new Observable(Promise.resolve(ctx));
    },
    post: (response) => new Observable(Promise.resolve(response)),
  };
  return { middleware: [middleware], middlewareMergeStrategy: 'append' as const };
}
type CallOptions = [] | [ReturnType<typeof abortOptions>];

export interface ClusterReader {
  scope(): Promise<ResolvedScope>;
  /** Lists `namespace` (default: the first namespace in scope); refuses any namespace outside the scope. */
  inventory(namespace?: string): Promise<Inventory>;
  observe(ref: string, snapshot: Record<string, unknown>): Promise<LiveObservation>;
}

const K8S_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const KINDS = new Set(['pods', 'deployments', 'services', 'rolebindings', 'roles', 'networkpolicies']);

export interface ParsedRef {
  namespace: string;
  kind: string;
  name: string;
}

/** Evidence refs are model output built from cluster text, so they are untrusted: the kind comes
 *  from a fixed table, the name must be a plain Kubernetes name, and the namespace must be in the
 *  watch scope. Anything else is refused before a single API call is made. */
export function parseEvidenceRef(ref: string, inScope: (namespace: string) => boolean): ParsedRef | undefined {
  const m = /^k8s:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(ref);
  if (!m) return undefined;
  const [, namespace, kind, name] = m;
  if (!inScope(namespace) || !KINDS.has(kind)) return undefined;
  if (name !== 'namespace-wide' && !K8S_NAME.test(name)) return undefined;
  return { namespace, kind, name };
}

function isNotFound(err: unknown): boolean {
  const e = err as { code?: number; statusCode?: number; response?: { status?: number } };
  return e?.code === 404 || e?.statusCode === 404 || e?.response?.status === 404;
}

/** Deployment-owned pods are named <deployment>-<replicaset hash>-<pod hash>; the owning
 *  ReplicaSet is <deployment>-<replicaset hash>. */
function workloadOf(owner: { kind?: string; name?: string } | undefined): string | undefined {
  if (!owner?.name) return undefined;
  if (owner.kind === 'ReplicaSet') return owner.name.replace(/-[a-z0-9]{6,10}$/, '');
  // A CronJob's Jobs are named <cronjob>-<scheduled time as minutes since the epoch>.
  if (owner.kind === 'Job') return owner.name.replace(/-\d{6,}$/, '');
  return owner.name;
}

function podProblem(pod: PodInfoSource): string | undefined {
  const statuses = pod.status?.containerStatuses ?? [];
  for (const s of statuses) {
    const reason = s.state?.waiting?.reason ?? s.state?.terminated?.reason;
    if (reason && reason !== 'Completed') return reason;
  }
  const phase = pod.status?.phase;
  if (phase === 'Succeeded') return undefined;
  if (phase && phase !== 'Running') return phase;
  if (statuses.some((s) => !s.ready)) return 'not ready';
  const restarts = statuses.reduce((n, s) => n + (s.restartCount ?? 0), 0);
  if (restarts >= 5) return `${restarts} restarts`;
  return undefined;
}

interface PodInfoSource {
  metadata?: { name?: string; ownerReferences?: Array<{ kind?: string; name?: string }>; creationTimestamp?: Date | string };
  spec?: { nodeName?: string; containers?: Array<{ image?: string }> };
  status?: {
    phase?: string;
    startTime?: Date | string;
    containerStatuses?: Array<{
      ready?: boolean;
      restartCount?: number;
      state?: { waiting?: { reason?: string }; terminated?: { reason?: string } };
    }>;
  };
}

function toPodInfo(pod: PodInfoSource): PodInfo {
  const statuses = pod.status?.containerStatuses ?? [];
  const total = pod.spec?.containers?.length ?? statuses.length;
  const readyCount = statuses.filter((s) => s.ready).length;
  const started = pod.status?.startTime ?? pod.metadata?.creationTimestamp;
  return {
    name: pod.metadata?.name ?? '',
    phase: pod.status?.phase ?? 'Unknown',
    ready: `${readyCount}/${total}`,
    restarts: statuses.reduce((n, s) => n + (s.restartCount ?? 0), 0),
    workload: workloadOf(pod.metadata?.ownerReferences?.[0]),
    ownerKind: pod.metadata?.ownerReferences?.[0]?.kind,
    node: pod.spec?.nodeName,
    image: pod.spec?.containers?.[0]?.image,
    startedAt: started ? new Date(started).toISOString() : undefined,
    problem: podProblem(pod),
  };
}

function portLabel(p: { port?: number; nodePort?: number; protocol?: string }): string {
  return `${p.nodePort ? p.nodePort + '→' : ''}${p.port}/${p.protocol ?? 'TCP'}`;
}

function countBy<T>(items: T[], key: (t: T) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const i of items) m.set(key(i), (m.get(key(i)) ?? 0) + 1);
  return m;
}

export class KubeClusterReader implements ClusterReader {
  constructor(
    private readonly apis: ClusterApis,
    private readonly scopeSource: ScopeSource,
    /** Set for a remote cluster: read failures are then logged as a fixed line naming the cluster, never the
     *  error text (it can carry the remote address). */
    private readonly remoteLabel?: string,
    /** Set for a remote cluster only; a local reader is called exactly as before. */
    private readonly limits?: RemoteReadLimits,
  ) {}

  private inFlight = 0;

  /** Runs one API call. Local: as is. Remote: refuses when `maxInFlight` calls are open, aborts the request at the
   *  deadline, and races the deadline so a client that cannot be aborted still returns on time. The slot is freed
   *  only when the underlying request settles, and after a timeout only `holdAfterTimeoutMs` later: client-node
   *  builds a fresh HTTP agent per request, and an aborted TLS connect that never completed keeps its socket until
   *  undici's own connect timeout (10 s), so releasing the slot at the abort would let a tar-pit pile sockets up.
   *  A late rejection is swallowed here, never left unhandled. */
  private async call<T>(run: (...options: CallOptions) => Promise<T>): Promise<T> {
    const limits = this.limits;
    if (!limits) return run();
    if (this.inFlight >= limits.maxInFlight) throw new RemoteReadTimeoutError();
    const controller = new AbortController();
    let timedOut = false;
    this.inFlight++;
    const work = run(abortOptions(controller.signal));
    const free = () => { this.inFlight--; };
    const settled = () => {
      if (!timedOut) return free();
      setTimeout(free, limits.holdAfterTimeoutMs ?? SOCKET_HOLD_AFTER_TIMEOUT_MS).unref();
    };
    work.then(settled, settled);
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new RemoteReadTimeoutError());
        controller.abort();
      }, limits.timeoutMs);
    });
    try {
      return await Promise.race([work, deadline]);
    } catch (err) {
      if (timedOut) throw new RemoteReadTimeoutError();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  scope(): Promise<ResolvedScope> {
    return this.scopeSource.scope();
  }

  async inventory(requested?: string): Promise<Inventory> {
    const namespace = requested ?? (await this.scopeSource.scope()).namespaces[0];
    if (namespace === undefined || !(await this.scopeSource.inScope(namespace))) throw new NamespaceOutOfScopeError();
    const [pods, deployments, services] = await Promise.all([
      this.call((...o) => this.apis.core.listNamespacedPod({ namespace }, ...o)),
      this.call((...o) => this.apis.apps.listNamespacedDeployment({ namespace }, ...o)),
      this.call((...o) => this.apis.core.listNamespacedService({ namespace }, ...o)),
    ]);
    return {
      namespace,
      fetchedAt: new Date().toISOString(),
      pods: (pods.items ?? []).map((p) => toPodInfo(p as PodInfoSource)),
      deployments: (deployments.items ?? []).map((d) => {
        const desired = d.spec?.replicas ?? 0;
        const ready = d.status?.readyReplicas ?? 0;
        return {
          name: d.metadata?.name ?? '',
          desired,
          ready,
          image: d.spec?.template?.spec?.containers?.[0]?.image,
          problem: ready < desired ? `${ready} of ${desired} replicas ready` : undefined,
        };
      }),
      services: (services.items ?? []).map((s) => {
        const type = s.spec?.type ?? 'ClusterIP';
        return {
          name: s.metadata?.name ?? '',
          type,
          ports: (s.spec?.ports ?? []).map(portLabel),
          exposed: type === 'NodePort' || type === 'LoadBalancer',
        };
      }),
    };
  }

  async observe(ref: string, snapshot: Record<string, unknown>): Promise<LiveObservation> {
    const watched = new Set((await this.scopeSource.scope()).namespaces);
    const parsed = parseEvidenceRef(ref, (ns) => watched.has(ns));
    if (!parsed) return { ref, state: 'unsupported', facts: [], drift: [] };
    try {
      return await this.read(ref, parsed, snapshot);
    } catch (err) {
      if (isNotFound(err)) {
        return {
          ref,
          state: 'not-found',
          facts: [],
          drift: [`${parsed.kind.replace(/s$/, '')} ${parsed.name} no longer exists (replaced, deleted or fixed since the agent looked)`],
        };
      }
      if (err instanceof RemoteReadTimeoutError) {
        console.error(`[cluster-reader] ${this.remoteLabel ?? 'cluster'} ${parsed.kind}/${parsed.name} read timed out`);
        return { ref, state: 'error', facts: [REMOTE_TIMEOUT_MESSAGE], drift: [] };
      }
      // The message can carry endpoints or tokens; operators get it in the server log only.
      if (this.remoteLabel) console.error(`[cluster-reader] ${this.remoteLabel} ${parsed.kind}/${parsed.name} read failed`);
      else console.error(`[cluster-reader] ${parsed.kind}/${parsed.name} read failed:`, err instanceof Error ? err.message : err);
      return { ref, state: 'error', facts: [], drift: [] };
    }
  }

  private async read(ref: string, { namespace, kind, name }: ParsedRef, snapshot: Record<string, unknown>): Promise<LiveObservation> {
    const wide = name === 'namespace-wide';
    const found = (facts: string[], drift: string[] = []): LiveObservation => ({ ref, state: 'found', facts, drift });

    if (kind === 'pods' && !wide) {
      const info = toPodInfo((await this.call((...o) => this.apis.core.readNamespacedPod({ name, namespace }, ...o))) as PodInfoSource);
      const drift: string[] = [];
      if (typeof snapshot.phase === 'string' && snapshot.phase !== info.phase) {
        drift.push(`phase was ${snapshot.phase} when the agent looked, now ${info.phase}`);
      }
      const saved = Array.isArray(snapshot.containerStatuses)
        ? (snapshot.containerStatuses as Array<{ restartCount?: number }>).reduce((n, s) => n + (s.restartCount ?? 0), 0)
        : undefined;
      if (saved !== undefined && saved !== info.restarts) drift.push(`restarts were ${saved}, now ${info.restarts}`);
      const facts = [`phase ${info.phase}`, `ready ${info.ready}`, `restarts ${info.restarts}`];
      if (info.problem) facts.push(`problem: ${info.problem}`);
      return found(facts, drift);
    }

    if (kind === 'services') {
      if (wide) {
        const list = (await this.call((...o) => this.apis.core.listNamespacedService({ namespace }, ...o))).items ?? [];
        const types = countBy(list, (s) => s.spec?.type ?? 'ClusterIP');
        const facts = [`${list.length} services`, ...[...types].map(([t, n]) => `${n} ${t}`)];
        const savedList = snapshot.services;
        const drift =
          Array.isArray(savedList) && savedList.length !== list.length
            ? [`agent saved ${savedList.length} services, live has ${list.length}`]
            : [];
        return found(facts, drift);
      }
      const s = await this.call((...o) => this.apis.core.readNamespacedService({ name, namespace }, ...o));
      return found([`type ${s.spec?.type ?? 'ClusterIP'}`, ...(s.spec?.ports ?? []).map((p) => `port ${portLabel(p)}`)]);
    }

    if (kind === 'rolebindings') {
      if (wide) {
        const list = (await this.call((...o) => this.apis.rbac.listNamespacedRoleBinding({ namespace }, ...o))).items ?? [];
        return found([`${list.length} rolebindings`]);
      }
      const rb = await this.call((...o) => this.apis.rbac.readNamespacedRoleBinding({ name, namespace }, ...o));
      const facts = [`grants ${rb.roleRef?.kind}/${rb.roleRef?.name}`];
      for (const s of rb.subjects ?? []) facts.push(`to ${s.kind} ${s.namespace ? s.namespace + '/' : ''}${s.name}`);
      return found(facts);
    }

    if (kind === 'networkpolicies') {
      if (wide) {
        const list = (await this.call((...o) => this.apis.networking.listNamespacedNetworkPolicy({ namespace }, ...o))).items ?? [];
        return found([`${list.length} network policies`]);
      }
      await this.call((...o) => this.apis.networking.readNamespacedNetworkPolicy({ name, namespace }, ...o));
      return found(['network policy exists']);
    }

    if (kind === 'deployments' && !wide) {
      const d = await this.call((...o) => this.apis.apps.readNamespacedDeployment({ name, namespace }, ...o));
      return found([`${d.status?.readyReplicas ?? 0} of ${d.spec?.replicas ?? 0} replicas ready`]);
    }

    if (kind === 'roles' && !wide) {
      const r = await this.call((...o) => this.apis.rbac.readNamespacedRole({ name, namespace }, ...o));
      return found([`${(r.rules ?? []).length} rules`]);
    }

    return { ref, state: 'unsupported', facts: [], drift: [] };
  }
}
