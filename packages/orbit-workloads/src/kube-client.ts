import { AppsV1Api, CoreV1Api, KubeConfig, RbacAuthorizationV1Api } from '@kubernetes/client-node';

export interface KubeClients {
  core: CoreV1Api;
  apps: AppsV1Api;
  rbac: RbacAuthorizationV1Api;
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
    apps: kc.makeApiClient(AppsV1Api),
    rbac: kc.makeApiClient(RbacAuthorizationV1Api),
  };
}
