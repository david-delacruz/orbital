/**
 * Formats an unknown catch-block error into a diagnostic string, preserving `err.cause`.
 *
 * Node's `fetch` (undici) throws `TypeError: fetch failed` for ALL connection-level failures
 * (DNS failure, ECONNREFUSED, TLS errors) -- the actually diagnostic detail (e.g.
 * `getaddrinfo ENOTFOUND host` vs `connect ECONNREFUSED`) lives in `err.cause`, not
 * `err.message`, which is the same generic string in every case.
 *
 * Local to `packages/server` (mirrors packages/orchestrator/src/delivery/http-error.ts's own
 * `formatFetchError()`) -- `packages/server` has never imported from `packages/orchestrator`,
 * and this project's dependency rules (see root CLAUDE.md) don't allow introducing that
 * cross-package dependency here.
 */
export function formatFetchError(err: unknown): string {
  if (err instanceof Error) {
    if (err.cause instanceof Error) {
      return `${err.message}: ${err.cause.message}`;
    }
    return err.message;
  }
  return String(err);
}
