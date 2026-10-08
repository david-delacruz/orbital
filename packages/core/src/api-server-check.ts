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
// OpenSSL/Node TLS families: includes undici's `fetch failed` wrapping ERR_SSL_PACKET_LENGTH_TOO_LONG (HTTPS to a plain-HTTP port).
const TLS_CODE = /^(ERR_SSL_|ERR_TLS_|CERT_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO|HOSTNAME_MISMATCH)/;
const SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;

/** A real HTTP status only (100-599): DOMException codes such as TimeoutError 23 and AbortError 20 are not statuses. */
function httpStatus(err: Record<string, unknown>): number | undefined {
  const response = err.response as { status?: unknown } | null | undefined;
  for (const v of [err.code, err.statusCode, response?.status]) {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599) return v;
  }
  return undefined;
}

export interface ApiServerErrorInfo {
  name?: string;
  code?: string;
  status?: number;
}

/** The only parts of a failing check's error that may be logged: its name, code and HTTP status, each only
 *  when it is a short identifier token. Never the message, which can carry endpoints or key fragments. */
export function describeApiServerError(err: unknown): ApiServerErrorInfo {
  if (typeof err !== 'object' || err === null) return {};
  const e = err as Record<string, unknown>;
  const cause = typeof e.cause === 'object' && e.cause !== null ? (e.cause as Record<string, unknown>) : undefined;
  const out: ApiServerErrorInfo = {};
  if (typeof e.name === 'string' && SAFE_TOKEN.test(e.name)) out.name = e.name;
  for (const c of [cause?.code, e.code]) {
    const code = typeof c === 'number' ? String(c) : c;
    if (typeof code === 'string' && SAFE_TOKEN.test(code)) { out.code = code; break; }
  }
  const status = httpStatus(e);
  if (status !== undefined) out.status = status;
  return out;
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
    if (TLS_CODE.test(code)) return 'tls';
    if (NETWORK_CODES.has(code)) return 'unreachable';
  }
  // A socket failure that carries no code: undici's `TypeError: fetch failed` and node-fetch's `type: 'system'`.
  if (e.type === 'system' || (err instanceof TypeError && err.message === 'fetch failed')) return 'unreachable';
  return 'error';
}

export function apiServerHint(
  state: ApiServerState,
  ctx: { allowedCidrs?: string; serviceHost?: string; redact?: boolean },
): string | null {
  switch (state) {
    case 'unreachable': {
      // redact: for an unauthenticated route (/health). The control-plane addresses stay in the operator's log.
      const where = ctx.redact
        ? 'The CIDRs the NetworkPolicy allows and the address the pod resolves the API at are in the server log. '
        : `Allowed now: ${ctx.allowedCidrs || '(unknown)'}. The pod resolves the API at ${ctx.serviceHost || '(unknown)'}. `;
      return (
        'This pod cannot reach the Kubernetes API server (the connection was refused or did not answer). Most often the NetworkPolicy egress rule ' +
        `does not match your cluster's API endpoint. ${where}Run helm upgrade against the cluster to ` +
        're-detect, or set network.apiServer.cidrs to the ClusterIP and the endpoint IPs from: ' +
        "kubectl get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}'; " +
        "kubectl get endpointslice kubernetes -n default -o jsonpath='{.endpoints[*].addresses[*]}' " +
        '(each + /32, IPv6 /128).'
      );
    }
    case 'unauthorized':
      return "The API server rejected this pod's ServiceAccount token (401/403 on /version). Check that the orbit-workloads ServiceAccount exists and its token is mounted.";
    case 'tls':
      return 'TLS to the API server failed. Check that nothing intercepts traffic between the pod and the API server.';
    case 'error':
      return 'The API server check failed for an unrecognised reason; the error name, code and HTTP status are in the server log.';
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
  /** Use the hint without allowedCidrs and serviceHost (for an unauthenticated route). */
  redact?: boolean;
  /** Called with the safe error description (name, code, HTTP status) when the check fails. */
  onError?: (info: ApiServerErrorInfo) => void;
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
    o.onError?.(describeApiServerError(err));
    return { state, checkedAt: now(), hint: apiServerHint(state, o) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
