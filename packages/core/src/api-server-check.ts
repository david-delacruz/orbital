/** Classification of a Kubernetes API-server reachability check (ADR 0012 D3). Pure: the actual call
 *  is injected as a function, so the server and the orchestrator share one vocabulary and one set of
 *  fixed hints. Raw error messages are never part of a status: provider and cluster errors can carry
 *  endpoints, names or key fragments. */
export type ApiServerState = 'pending' | 'ok' | 'unreachable' | 'unauthorized' | 'tls' | 'error' | 'not-in-cluster';
export type ApiServerFailure = Exclude<ApiServerState, 'ok' | 'pending' | 'not-in-cluster'>;

export interface ApiServerStatus {
  state: ApiServerState;
  checkedAt: string | null;
  hint: string | null;
}

export class ApiServerTimeoutError extends Error {
  constructor(message = 'API server check timed out') {
    super(message);
    this.name = 'ApiServerTimeoutError';
  }
}

const NETWORK_CODES = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET']);
const TLS_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function httpStatus(err: Record<string, unknown>): number | undefined {
  if (typeof err.code === 'number') return err.code;
  if (typeof err.statusCode === 'number') return err.statusCode;
  const response = err.response as { status?: unknown } | null | undefined;
  return typeof response?.status === 'number' ? response.status : undefined;
}

export function classifyApiServerError(err: unknown): ApiServerFailure {
  if (err instanceof ApiServerTimeoutError) return 'unreachable';
  if (typeof err !== 'object' || err === null) return 'error';
  const e = err as Record<string, unknown>;
  const status = httpStatus(e);
  if (status === 401 || status === 403) return 'unauthorized';
  // fetch-style errors wrap the socket error one level down.
  const cause = typeof e.cause === 'object' && e.cause !== null ? (e.cause as Record<string, unknown>) : undefined;
  for (const code of [e.code, cause?.code]) {
    if (typeof code !== 'string') continue;
    if (TLS_CODES.has(code)) return 'tls';
    if (NETWORK_CODES.has(code)) return 'unreachable';
  }
  // A socket failure that carries no code: undici's `TypeError: fetch failed` and node-fetch's `type: 'system'`.
  if (e.type === 'system' || (err instanceof TypeError && err.message === 'fetch failed')) return 'unreachable';
  return 'error';
}

export function apiServerHint(state: ApiServerState, ctx: { allowedCidrs?: string; serviceHost?: string }): string | null {
  switch (state) {
    case 'unreachable':
      return (
        'This pod cannot reach the Kubernetes API server (no answer in 5s). Most often the NetworkPolicy egress rule ' +
        `does not match your cluster's API endpoint. Allowed now: ${ctx.allowedCidrs || '(unknown)'}. ` +
        `The pod resolves the API at ${ctx.serviceHost || '(unknown)'}. Run helm upgrade against the cluster to ` +
        're-detect, or set network.apiServer.cidrs to the ClusterIP and the endpoint IPs from: ' +
        "kubectl get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}'; " +
        "kubectl get endpointslice kubernetes -n default -o jsonpath='{.endpoints[*].addresses[*]}' " +
        '(each + /32, IPv6 /128).'
      );
    case 'unauthorized':
      return "The API server rejected this pod's ServiceAccount token (401/403 on /version). Check that the orbit-workloads ServiceAccount exists and its token is mounted.";
    case 'tls':
      return 'TLS to the API server failed. Check that nothing intercepts traffic between the pod and the API server.';
    case 'error':
      return 'The API server check failed for an unrecognised reason; see the server log.';
    case 'ok':
    case 'pending':
    case 'not-in-cluster':
      return null;
  }
}

export interface RunApiServerCheckOptions {
  call: () => Promise<unknown>;
  timeoutMs: number;
  now?: () => string;
  inCluster: boolean;
  allowedCidrs?: string;
  serviceHost?: string;
}

export async function runApiServerCheck(o: RunApiServerCheckOptions): Promise<ApiServerStatus> {
  if (!o.inCluster) return { state: 'not-in-cluster', checkedAt: null, hint: null };
  const now = o.now ?? (() => new Date().toISOString());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ApiServerTimeoutError()), o.timeoutMs);
    });
    // The call is started inside the try so a synchronous throw is classified, and its late rejection
    // after a timeout is swallowed so it cannot become an unhandled rejection.
    const call = Promise.resolve().then(o.call);
    call.catch(() => undefined);
    await Promise.race([call, timeout]);
    return { state: 'ok', checkedAt: now(), hint: null };
  } catch (err) {
    const state = classifyApiServerError(err);
    return { state, checkedAt: now(), hint: apiServerHint(state, o) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
