import { KubeConfig } from '@kubernetes/client-node';
import { remoteClientOptions, TokenFileAuthenticator, type RemoteClusterConfig } from '@orbital/core';

/** The ONLY way the server builds a remote KubeConfig (ADR 0013 D6), the same few lines the orchestrator uses
 *  against the same core options: `loadFromOptions` with the pinned CA and the Orbital token-file authenticator.
 *  Never `loadFromDefault` or `loadFromFile`, so a remote read can never use the pod's own ServiceAccount. */
export function buildRemoteKubeConfig(cfg: RemoteClusterConfig, auth: TokenFileAuthenticator = new TokenFileAuthenticator()): KubeConfig {
  const kc = new KubeConfig();
  kc.loadFromOptions(remoteClientOptions(cfg));
  kc.addAuthenticator(auth as unknown as Parameters<KubeConfig['addAuthenticator']>[0]);
  return kc;
}
