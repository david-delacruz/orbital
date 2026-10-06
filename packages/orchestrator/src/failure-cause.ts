/** Names WHY an investigation failed, from a fixed list of plain sentences.
 *
 *  Until now every failure was recorded as the bare word "error". When the model provider ran out
 *  of credit, Orbital recorded ~960 identical "error" entries a day, the UI kept saying "Shield
 *  active", and the only place the cause appeared was a pod log. The cause is now carried on the
 *  verdict so the control room can say it.
 *
 *  Only these fixed sentences are ever returned, never the matched text: provider errors can
 *  contain endpoints, request ids or key fragments, and verdicts are stored and shown to users. */

function messagesOf(err: unknown): string {
  if (!(err instanceof Error)) return '';
  const nested = (err as { error?: { message?: unknown } }).error?.message;
  return [err.message, typeof nested === 'string' ? nested : ''].join(' ');
}

export function classifyFailure(err: unknown): string | undefined {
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
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|socket hang up/i.test(text)) {
    return 'the model endpoint is unreachable';
  }
  return undefined;
}
