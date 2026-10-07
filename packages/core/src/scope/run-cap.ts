/** Effective per-run spend cap (ADR 0011 D7). In a multi-namespace scope one tick can visit many
 *  namespaces, so each orbit run is clamped to its share of the daily cap: with `orbitCount` orbits
 *  and at least `dailyCapMinTicks` ticks per day, one tick across all orbits spends at most
 *  `maxUsdPerDay / dailyCapMinTicks`. Legacy single-namespace scopes keep today's semantics. */
export interface RunCapInput {
  maxUsdPerRun?: number;
  maxUsdPerDay?: number;
  dailyCapMinTicks?: number;
  orbitCount: number;
  multi: boolean;
}

export function effectiveMaxUsdPerRun(o: RunCapInput): number | undefined {
  if (!o.multi) return o.maxUsdPerRun;
  const perDay = o.maxUsdPerDay ?? 0;
  if (!(perDay > 0)) return o.maxUsdPerRun;
  const ticks = Math.max(1, o.dailyCapMinTicks ?? 1);
  const share = perDay / (ticks * Math.max(1, o.orbitCount));
  // 0 or undefined means "no per-run cap", so the daily share becomes the cap.
  return o.maxUsdPerRun && o.maxUsdPerRun > 0 ? Math.min(o.maxUsdPerRun, share) : share;
}
