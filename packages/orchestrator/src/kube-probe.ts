import { KubeConfig, VersionApi } from '@kubernetes/client-node';

/** Whether the Kubernetes API server answers at all, checked before an orbit run so a blocked or
 *  unauthorised API fails fast with a fixed cause instead of waiting out the 120 s investigation
 *  timeout (a dropped connection hangs, and TimeoutError would hide the real cause). */
export type KubeApiProbe = 'ok' | 'unreachable' | 'unauthorized' | 'error';

export async function probeKubeApi(getVersion: () => Promise<unknown>, timeoutMs = 5_000): Promise<KubeApiProbe> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const call = getVersion();
  call.catch(() => undefined); // a rejection after the timeout won must not become unhandled
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  try {
    const r = await Promise.race([call.then(() => 'ok' as const), timeout]);
    return r === 'timeout' ? 'unreachable' : 'ok';
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 401) return 'unauthorized';
    return typeof code === 'number' ? 'error' : 'unreachable';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Read-only: GET /version only (a non-resource URL every authenticated identity may read). */
export function createKubeProbe(): () => Promise<KubeApiProbe> {
  const kc = new KubeConfig();
  kc.loadFromDefault();
  const api = kc.makeApiClient(VersionApi);
  return () => probeKubeApi(() => api.getCode());
}
