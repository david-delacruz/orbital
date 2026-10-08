/** Least-recently-visited-first ordering of namespaces for one orbit (ADR 0011 D6). Pure: the state
 *  is a map of `<orbit>/<namespace>` to a monotonically comparable visit time. */
export type RotationState = Record<string, number>;

export function rotationKey(orbit: string, namespace: string): string {
  return `${orbit}/${namespace}`;
}

/** Never-visited namespaces first, then oldest visit first; ties by name. Does not mutate its input. */
export function orderForRun(namespaces: string[], orbit: string, state: RotationState): string[] {
  const lastVisit = (ns: string): number => state[rotationKey(orbit, ns)] ?? Number.NEGATIVE_INFINITY;
  return [...new Set(namespaces)].sort((a, b) => {
    const la = lastVisit(a);
    const lb = lastVisit(b);
    if (la !== lb) return la < lb ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}
