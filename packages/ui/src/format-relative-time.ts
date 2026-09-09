const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Pure — no I/O, no Date.now() default so callers/tests can pin "now". Coarse buckets only
 *  (min/hr/day), matching `orbital-view-fields.md`'s "issuedAt (relative, e.g. '6 min ago')". */
export function formatRelativeTime(isoString: string, nowMs: number = Date.now()): string {
  const thenMs = new Date(isoString).getTime();
  const diffMs = Math.max(0, nowMs - thenMs);

  if (diffMs < MINUTE_MS) return 'just now';
  if (diffMs < HOUR_MS) return `${Math.floor(diffMs / MINUTE_MS)} min ago`;
  if (diffMs < DAY_MS) return `${Math.floor(diffMs / HOUR_MS)} hr ago`;
  const days = Math.floor(diffMs / DAY_MS);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
