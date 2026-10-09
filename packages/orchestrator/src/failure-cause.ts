/** Names WHY an investigation failed, from a fixed list of plain sentences.
 *
 *  Until now every failure was recorded as the bare word "error". When the model provider ran out
 *  of credit, Orbital recorded ~960 identical "error" entries a day, the UI kept saying "Shield
 *  active", and the only place the cause appeared was a pod log. The cause is now carried on the
 *  verdict so the control room can say it.
 *
 *  Only these fixed sentences are ever returned, never the matched text: provider errors can
 *  contain endpoints, request ids or key fragments, and verdicts are stored and shown to users. */

import { FAILURE_CAUSE, isKubeToolName, kubeDeniedCause } from '@orbital/core';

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

/** Failures of the orbit read tools surface as `<tool> failed: <client message>`, and the Kubernetes
 *  client's message starts with `HTTP-Code: <code>`. These are about the cluster, not the model, so
 *  they are classified BEFORE the model rules: a 403 here is RBAC, not a rejected API key. */
const KUBE_TOOL_FAILURE = /^([a-z_]+) failed: /;

export function classifyKubeToolFailure(err: unknown): string | undefined {
  if (!(err instanceof Error)) return undefined;
  const m = KUBE_TOOL_FAILURE.exec(err.message);
  const tool = m?.[1];
  if (!m || tool === undefined || !isKubeToolName(tool)) return undefined;
  const rest = err.message.slice(m[0].length);
  if (/^HTTP-Code: 403\b/.test(rest)) return kubeDeniedCause(tool);
  if (/^HTTP-Code: 401\b/.test(rest)) return FAILURE_CAUSE.kubeUnauthorized;
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|fetch failed|socket hang up/i.test(rest)) {
    return FAILURE_CAUSE.kubeUnreachable;
  }
  return FAILURE_CAUSE.kubeReadFailed;
}

export function classifyFailure(err: unknown): string | undefined {
  if (chainHasName(err, 'ModelNotConfiguredError')) return FAILURE_CAUSE.noModelKey;
  if (chainHasName(err, 'ModelOutputTruncatedError')) return FAILURE_CAUSE.modelOutputTruncated;
  if (chainHasName(err, 'ModelOutputEmptyError')) return FAILURE_CAUSE.modelOutputEmpty;
  if (chainHasName(err, 'ModelOutputNotJsonError')) return FAILURE_CAUSE.modelOutputNotJson;
  if (chainHasName(err, 'ModelOutputWrongShapeError')) return FAILURE_CAUSE.modelOutputWrongShape;
  const kube = classifyKubeToolFailure(err);
  if (kube) return kube;
  const text = messagesOf(err);
  if (/credit balance|billing|insufficient[ _-]?(funds|quota|credit)|payment required/i.test(text)) {
    return FAILURE_CAUSE.modelBilling;
  }
  if (/\b(401|403)\b|invalid[ _-]?x?-?api[ _-]?key|authentication|unauthori[sz]ed/i.test(text)) {
    return FAILURE_CAUSE.modelCredentials;
  }
  if (/\b429\b|rate[ _-]?limit|overloaded/i.test(text)) {
    return FAILURE_CAUSE.modelRateLimited;
  }
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|socket hang up|endpoint unavailable|timed out/i.test(text)) {
    return FAILURE_CAUSE.modelUnreachable;
  }
  return undefined;
}
