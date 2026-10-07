/** Names WHY an investigation failed, from a fixed list of plain sentences.
 *
 *  Until now every failure was recorded as the bare word "error". When the model provider ran out
 *  of credit, Orbital recorded ~960 identical "error" entries a day, the UI kept saying "Shield
 *  active", and the only place the cause appeared was a pod log. The cause is now carried on the
 *  verdict so the control room can say it.
 *
 *  Only these fixed sentences are ever returned, never the matched text: provider errors can
 *  contain endpoints, request ids or key fragments, and verdicts are stored and shown to users. */

const MAX_CAUSE_DEPTH = 5;

/** The orchestrator's errors are wrappers: `LocalModelUnavailableError: Local model endpoint
 *  unavailable` carries the provider's real error in `.cause`, and SDK errors keep the provider
 *  message under `.error.message`. Collect all of it (bounded, cycle-safe) so the real reason is
 *  matched, not the generic wrapper text. */
function messagesOf(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error && !seen.has(current); depth++) {
    seen.add(current);
    parts.push(current.message);
    const nested = (current as { error?: { message?: unknown } }).error?.message;
    if (typeof nested === 'string') parts.push(nested);
    current = (current as { cause?: unknown }).cause;
  }
  return parts.join(' ');
}

/** True when any error in the bounded cause chain carries the given `name`. */
function chainHasName(err: unknown, name: string): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error && !seen.has(current); depth++) {
    if (current.name === name) return true;
    seen.add(current);
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export function classifyFailure(err: unknown): string | undefined {
  if (chainHasName(err, 'ModelNotConfiguredError')) {
    return 'no model API key is configured (set models.byo.existingSecret or models.byo.apiKey)';
  }
  const text = messagesOf(err);
  if (/credit balance|billing|insufficient[ _-]?(funds|quota|credit)|payment required/i.test(text)) {
    return 'the model provider account is out of credit (billing)';
  }
  if (/\b(401|403)\b|invalid[ _-]?x?-?api[ _-]?key|authentication|unauthori[sz]ed/i.test(text)) {
    return 'the model provider rejected the credentials';
  }
  if (/\b429\b|rate[ _-]?limit|overloaded/i.test(text)) {
    return 'the model provider rate-limited the request';
  }
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|socket hang up|endpoint unavailable|timed out/i.test(text)) {
    return 'the model endpoint is unreachable';
  }
  return undefined;
}
