import { KubeConfig, RbacAuthorizationV1Api } from '@kubernetes/client-node';

export interface RemediationKubeClients {
  rbac: RbacAuthorizationV1Api;
}

export interface CreateRemediationKubeClientsOptions {
  /** Explicit kubeconfig path (e.g. a `kind` cluster's kubeconfig in tests). Falls back to
   *  the default kubeconfig resolution (KUBECONFIG env var / ~/.kube/config) when omitted. */
  kubeconfigPath?: string;
}

/**
 * Identical construction pattern to orbit-workloads/src/kube-client.ts -- the separation from
 * the read-only orbits comes entirely from Helm's `serviceAccountName: orbital-remediation` on
 * this Pod, not from any code-level difference here.
 */
export function createRemediationKubeClients(
  options: CreateRemediationKubeClientsOptions = {},
): RemediationKubeClients {
  const kc = new KubeConfig();
  if (options.kubeconfigPath) {
    kc.loadFromFile(options.kubeconfigPath);
  } else {
    kc.loadFromDefault();
  }
  return { rbac: kc.makeApiClient(RbacAuthorizationV1Api) };
}
