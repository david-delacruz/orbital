/**
 * Deterministic bounds on raw cluster text before it reaches a model. The cluster controls how
 * much text exists (events, log lines), so the size of a prompt must not depend on it: one noisy
 * namespace once sent ~180K tokens (90% of the context window) in a single call.
 *
 * Nothing is dropped silently: every cut leaves a "[truncated: ...]" marker inside the data the
 * model sees. The data stays data -- these helpers only remove or shorten it, they never add
 * instruction text derived from the cluster.
 */

export const MAX_EVENTS = 200;
export const MAX_EVENT_CHARS = 20_000;
export const MAX_LOG_CHARS_TOTAL = 40_000;

interface EventLike {
  reason?: unknown;
  message?: unknown;
  type?: unknown;
  lastTimestamp?: unknown;
  eventTime?: unknown;
  involvedObject?: { kind?: unknown; name?: unknown };
}

function eventTime(e: EventLike): number {
  const ref = e.lastTimestamp ?? e.eventTime;
  const t = typeof ref === 'string' ? new Date(ref).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

function eventKey(e: EventLike): string {
  return JSON.stringify([e.reason, e.involvedObject?.kind, e.involvedObject?.name, e.message]);
}

/** `value` is the list_events result ({ events: [...] }). Anything else is returned as is. */
export function boundEvents(
  value: unknown,
  limits: { maxEvents?: number; maxChars?: number } = {},
): unknown {
  const maxEvents = limits.maxEvents ?? MAX_EVENTS;
  const maxChars = limits.maxChars ?? MAX_EVENT_CHARS;
  const list = (value as { events?: unknown } | null)?.events;
  if (!Array.isArray(list)) return value;
  const total = list.length;

  // De-duplicate by (reason, object, message), keeping the most recent occurrence.
  const newestFirst = [...(list as EventLike[])].sort((a, b) => eventTime(b) - eventTime(a));
  const seen = new Set<string>();
  const unique = newestFirst.filter((e) => {
    const k = eventKey(e);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // Warnings first, then everything else; each group stays newest first (the sort is stable).
  const ordered = [
    ...unique.filter((e) => e.type === 'Warning'),
    ...unique.filter((e) => e.type !== 'Warning'),
  ];

  const kept: EventLike[] = [];
  let chars = 2;
  for (const e of ordered) {
    if (kept.length >= maxEvents) break;
    chars += JSON.stringify(e).length + 1;
    if (chars > maxChars) break;
    kept.push(e);
  }

  if (kept.length === total && total === list.length && unique.length === total) return value;
  return { ...(value as object), events: kept, truncated: `[truncated: kept ${kept.length} of ${total} events]` };
}

/** Keeps the tail of each log (the most recent lines) so the whole map stays near `maxTotalChars`. */
export function boundLogs(logs: Record<string, string>, maxTotalChars = MAX_LOG_CHARS_TOTAL): Record<string, string> {
  const names = Object.keys(logs);
  const total = names.reduce((n, k) => n + logs[k]!.length, 0);
  if (total <= maxTotalChars) return logs;
  const perLog = Math.max(1, Math.floor(maxTotalChars / names.length));
  const out: Record<string, string> = {};
  for (const name of names) {
    const text = logs[name]!;
    out[name] = text.length <= perLog
      ? text
      : `[truncated: kept last ${perLog} of ${text.length} chars]\n${text.slice(text.length - perLog)}`;
  }
  return out;
}
