import type { RemoteClusterConfig } from './cluster-config.js';

export const ORBITAL_TOKEN_AUTH_PROVIDER = 'orbital-token-file';

/** Structural shape of the options `KubeConfig.loadFromOptions` takes. Core must not import
 *  @kubernetes/client-node, so this stays a plain object type that the consumers pass through. */
export interface RemoteClientOptions {
  clusters: Array<{ name: string; server: string; caFile: string; skipTLSVerify: false; tlsServerName?: string }>;
  users: Array<{ name: string; authProvider: { name: typeof ORBITAL_TOKEN_AUTH_PROVIDER; config: { path: string } } }>;
  contexts: Array<{ name: string; cluster: string; user: string }>;
  currentContext: string;
}

/** The only KubeConfig a remote cluster ever gets (ADR 0013 D6/D7): the CA is pinned from the mounted `ca.crt`,
 *  `skipTLSVerify` is the literal `false`, and the token is read from its file by the Orbital authenticator at
 *  request time, so the options never contain a credential, an exec plugin, a client key or a proxy. */
export function remoteClientOptions(cfg: RemoteClusterConfig): RemoteClientOptions {
  const dir = cfg.credentialsDir.replace(/\/+$/, '');
  return {
    clusters: [{
      name: cfg.name,
      server: cfg.server,
      caFile: `${dir}/ca.crt`,
      skipTLSVerify: false,
      ...(cfg.tlsServerName ? { tlsServerName: cfg.tlsServerName } : {}),
    }],
    users: [{
      name: `${cfg.name}-reader`,
      authProvider: { name: ORBITAL_TOKEN_AUTH_PROVIDER, config: { path: `${dir}/token` } },
    }],
    contexts: [{ name: cfg.name, cluster: cfg.name, user: `${cfg.name}-reader` }],
    currentContext: cfg.name,
  };
}
