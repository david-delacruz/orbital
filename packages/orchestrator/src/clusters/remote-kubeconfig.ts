import { KubeConfig } from '@kubernetes/client-node';
import { remoteClientOptions, TokenFileAuthenticator, type RemoteClusterConfig } from '@orbital/core';

/** The ONLY way a remote KubeConfig is built (ADR 0013 D6): `loadFromOptions` with the pinned-CA options and the
 *  Orbital token-file authenticator. It never calls `loadFromDefault` or `loadFromFile`, so a remote cluster can
 *  never use the pod's own ServiceAccount, a kubeconfig, an exec plugin or an insecure flag. One instance per
 *  cluster, never shared. Public client-node APIs only. */
export function buildRemoteKubeConfig(cfg: RemoteClusterConfig, auth: TokenFileAuthenticator = new TokenFileAuthenticator()): KubeConfig {
  const kc = new KubeConfig();
  kc.loadFromOptions(remoteClientOptions(cfg));
  // The authenticator is structurally compatible with client-node's Authenticator (isAuthProvider +
  // applyAuthentication); its `user` and `opts` types are wider there, so the interface type is bridged here.
  kc.addAuthenticator(auth as unknown as Parameters<KubeConfig['addAuthenticator']>[0]);
  return kc;
}
