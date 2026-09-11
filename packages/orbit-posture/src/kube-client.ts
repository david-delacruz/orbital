import { CoreV1Api, KubeConfig, NetworkingV1Api, RbacAuthorizationV1Api } from '@kubernetes/client-node';

export interface KubeClients {
  core: CoreV1Api;
  rbac: RbacAuthorizationV1Api;
  networking: NetworkingV1Api;
}

export interface CreateKubeClientsOptions {
  /** Explicit kubeconfig path (e.g. a `kind` cluster's kubeconfig in tests). Falls back to
   *  the default kubeconfig resolution (KUBECONFIG env var / ~/.kube/config) when omitted. */
  kubeconfigPath?: string;
}

export function createKubeClients(options: CreateKubeClientsOptions = {}): KubeClients {
  const kc = new KubeConfig();
  if (options.kubeconfigPath) {
    kc.loadFromFile(options.kubeconfigPath);
  } else {
    kc.loadFromDefault();
  }
  return {
    core: kc.makeApiClient(CoreV1Api),
    rbac: kc.makeApiClient(RbacAuthorizationV1Api),
    networking: kc.makeApiClient(NetworkingV1Api),
  };
}
