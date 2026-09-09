/**
 * Formats an unknown catch-block error into a diagnostic string, preserving `err.cause`.
 *
 * Node's `fetch` (undici) throws `TypeError: fetch failed` for ALL connection-level failures
 * (DNS failure, ECONNREFUSED, TLS errors) -- the actually diagnostic detail (e.g.
 * `getaddrinfo ENOTFOUND host` vs `connect ECONNREFUSED`) lives in `err.cause`, not
 * `err.message`, which is the same generic string in every case. Shared by slack.ts and
 * webhook.ts so both delivery channels report the same distinguishing detail.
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
