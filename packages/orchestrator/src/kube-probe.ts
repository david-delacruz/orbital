import { KubeConfig, VersionApi } from '@kubernetes/client-node';
import { runApiServerCheck, type ApiServerStatus } from '@orbital/core';

/** Whether the Kubernetes API server answers at all, checked before an orbit run so a blocked or
 *  unauthorised API fails fast with a fixed cause instead of waiting out the 120 s investigation
 *  timeout (a dropped connection hangs, and TimeoutError would hide the real cause).
 *
 *  There is exactly one probe: core's runApiServerCheck (ADR 0012 D3). The tick vocabulary below is that
 *  check's state narrowed to what an orbit tick records; the server and the orchestrator startup line use
 *  the same check, so they can never disagree about what "unreachable" means. */
export type KubeApiProbe = 'ok' | 'unreachable' | 'unauthorized' | 'error';

export interface CheckApiServerOptions {
  timeoutMs?: number;
  /** Shown in the unreachable hint: what the NetworkPolicy allows now and where the pod resolves the API. */
  allowedCidrs?: string;
  serviceHost?: string;
  now?: () => string;
}

/** The full shared status (state, checkedAt, fixed hint). Always probes: callers that must skip outside a
 *  cluster check `KUBERNETES_SERVICE_HOST` themselves. */
export function checkApiServer(getVersion: () => Promise<unknown>, opts: CheckApiServerOptions = {}): Promise<ApiServerStatus> {
  return runApiServerCheck({
    call: getVersion,
    timeoutMs: opts.timeoutMs ?? 5_000,
    inCluster: true,
    allowedCidrs: opts.allowedCidrs,
    serviceHost: opts.serviceHost,
    now: opts.now,
  });
}

export async function probeKubeApi(getVersion: () => Promise<unknown>, timeoutMs = 5_000): Promise<KubeApiProbe> {
  const { state } = await checkApiServer(getVersion, { timeoutMs });
  switch (state) {
    case 'ok':
      return 'ok';
    case 'unreachable':
      return 'unreachable';
    case 'unauthorized':
      return 'unauthorized';
    default:
      return 'error'; // tls, error (pending and not-in-cluster cannot occur here)
  }
}

/** Read-only: GET /version only (a non-resource URL every authenticated identity may read). */
export function createKubeProbe(): () => Promise<KubeApiProbe> {
  const kc = new KubeConfig();
  kc.loadFromDefault();
  const api = kc.makeApiClient(VersionApi);
  return () => probeKubeApi(() => api.getCode());
}

/** The startup self-check: one shared check against the live API, for the orchestrator's single ERROR line. */
export function createApiServerCheck(env: Record<string, string | undefined> = process.env): () => Promise<ApiServerStatus> {
  return async () => {
    if (!env.KUBERNETES_SERVICE_HOST) return { state: 'not-in-cluster', checkedAt: null, hint: null };
    const kc = new KubeConfig();
    kc.loadFromDefault();
    const api = kc.makeApiClient(VersionApi);
    return checkApiServer(() => api.getCode(), { allowedCidrs: env.ORBITAL_API_SERVER_CIDRS, serviceHost: env.KUBERNETES_SERVICE_HOST });
  };
}
