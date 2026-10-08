import type { CoreV1Api, V1Namespace } from '@kubernetes/client-node';
import { FAILURE_CAUSE, classifyApiServerError, kubeDeniedCause, type LiveNamespace } from '@orbital/core';

/** Read-only: one `listNamespace` call (verb `list` on `namespaces`, granted by the scope
 *  ClusterRole). The label selector is only passed in selector mode; filtering by exclusion,
 *  Terminating and name validity happens in `resolveNamespaces` (ADR 0011). */
export function createNamespaceLister(
  core: { listNamespace: (req: { labelSelector?: string }) => Promise<{ items?: V1Namespace[] }> } | Pick<CoreV1Api, 'listNamespace'>,
  selector?: string,
): () => Promise<LiveNamespace[]> {
  return async () => {
    const list = await core.listNamespace(selector ? { labelSelector: selector } : {});
    const live: LiveNamespace[] = [];
    for (const ns of list.items ?? []) {
      const name = ns.metadata?.name;
      if (!name) continue;
      live.push({ name, phase: ns.status?.phase });
    }
    return live;
  };
}

function statusOf(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const e = err as { code?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  for (const v of [e.code, e.statusCode, e.response?.status]) if (typeof v === 'number') return v;
  return undefined;
}

/** Names why namespace discovery failed, from the closed failure-cause set. Never the error text:
 *  Kubernetes errors carry user and resource names. */
export function classifyDiscoveryFailure(err: unknown): string {
  const status = statusOf(err);
  if (status === 403) return kubeDeniedCause('');
  if (status === 401) return FAILURE_CAUSE.kubeUnauthorized;
  return classifyApiServerError(err) === 'unreachable' ? FAILURE_CAUSE.kubeUnreachable : FAILURE_CAUSE.kubeReadFailed;
}
