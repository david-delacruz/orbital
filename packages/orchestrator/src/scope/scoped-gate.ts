import type { InputGate } from '@orbital/core';

/** Per-namespace view of the input gate (ADR 0011 D8): keys become `<namespace>/<kind>`, so the same
 *  data in two namespaces is never mistaken for "already handled". Legacy single-namespace runs do not
 *  use this and keep bare `kind` keys, so the persisted gate state is unchanged. */
export function scopedGate<G extends Pick<InputGate, 'unchanged' | 'commit' | 'discard'>>(
  gate: G | undefined,
  namespace: string,
): Pick<InputGate, 'unchanged' | 'commit' | 'discard'> | undefined {
  if (!gate) return undefined;
  const key = (kind: string): string => `${namespace}/${kind}`;
  return {
    unchanged: (kind, data, force) => gate.unchanged(key(kind), data, force),
    commit: (kind) => gate.commit(key(kind)),
    discard: (kind) => gate.discard(key(kind)),
  };
}
