/**
 * Default >1024 so the in-cluster stub container can bind without root or
 * CAP_NET_BIND_SERVICE, now that both Dockerfiles run as a non-root USER (P4.10 REM-FIX
 * finding #3). Port 80 (the prior default) is a privileged port on Linux.
 */
export const DEFAULT_STUB_PORT = 8080;

/** Pure — no I/O. An explicit PORT env var wins; otherwise DEFAULT_STUB_PORT. */
export function resolvePort(env: NodeJS.ProcessEnv | Record<string, string | undefined>): number {
  return Number(env.PORT ?? DEFAULT_STUB_PORT);
}
