import type { Verdict } from '@orbital/core';

export async function fetchVerdicts(): Promise<Verdict[]> {
  const res = await fetch('/api/verdicts');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export interface ClusterMeta {
  clusterName?: string;
  flavour?: string;
  nodes?: number;
}

/** Cluster identity for the header (packages/server GET /api/meta). Never throws: an
 *  unreachable or malformed response yields an empty object so the header omits what is unknown. */
export async function fetchMeta(): Promise<ClusterMeta> {
  try {
    const res = await fetch('/api/meta');
    if (!res.ok) return {};
    const body = (await res.json()) as ClusterMeta;
    const meta: ClusterMeta = {};
    if (typeof body.clusterName === 'string' && body.clusterName) meta.clusterName = body.clusterName;
    if (typeof body.flavour === 'string' && body.flavour) meta.flavour = body.flavour;
    if (typeof body.nodes === 'number' && body.nodes > 0) meta.nodes = body.nodes;
    return meta;
  } catch {
    return {};
  }
}

export async function fetchVerdictById(id: string): Promise<Verdict | undefined> {
  const res = await fetch(`/api/verdicts/${id}`);
  if (!res.ok) return undefined;
  return res.json();
}

/** Kicks off the approval-lifecycle flow for a verdict's `remediationAction` -- proxied by
 *  `server` into `remediation-executor` (packages/server/src/verdicts/apply.controller.ts).
 *  Mirrors `respondToApplyApproval()`'s convention below: returns `{error}` (parsed from the
 *  response body) on a non-2xx status -- e.g. a 502 carrying a structured `{error, detail}`
 *  body -- so the caller can distinguish that from `undefined` on a hard network-level failure
 *  (fetch itself rejecting). Never throws. */
export async function applyVerdict(
  id: string,
): Promise<{ approvalId: string; confirmationCode: string } | { error: string } | undefined> {
  let res: Response;
  try {
    res = await fetch(`/api/verdicts/${id}/apply`, { method: 'POST' });
  } catch {
    return undefined;
  }
  let body: { error?: string; approvalId?: string; confirmationCode?: string };
  try {
    body = await res.json();
  } catch {
    // REM-FIX cycle 9, Fix 2 (HIGH): an infrastructure-level 502/503/504 in front of `server`
    // commonly returns an HTML error page or a truncated body, not {error} JSON -- treat a
    // parse failure the same as the network-failure-equivalent `undefined`, matching this
    // function's own "never throws" doc-comment contract.
    return undefined;
  }
  if (!res.ok) return { error: body.error! };
  return body as { approvalId: string; confirmationCode: string };
}

/** Mirrors the Slack/webhook approval-response request shape
 *  (packages/server/src/approvals/approvals.controller.ts's `POST /api/approvals/:id/respond`).
 *  Kept even though nothing in this UI calls it yet -- the UI's own resolution path is
 *  deliberately token-free and uses `respondToApplyApproval` below instead. */
export async function respondToApproval(
  id: string,
  token: string,
  outcome: 'approve' | 'reject',
): Promise<{ ok: true } | undefined> {
  let res: Response;
  try {
    res = await fetch(`/api/approvals/${id}/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, outcome }),
    });
  } catch {
    return undefined;
  }
  if (!res.ok) return undefined;
  return res.json();
}

/** Resolves a pending apply-approval from the UI, token-free -- the `confirmationCode` returned
 *  by `applyVerdict()`'s original response proves the caller made that original request
 *  (packages/server/src/verdicts/apply.controller.ts's `POST /api/verdicts/:id/apply/respond`).
 *  Never a `callbackToken`: token custody lives entirely inside `remediation-executor`. Returns
 *  `{error}` (parsed from the response body) on a non-2xx status so the UI can distinguish
 *  "already resolved" (409) from an invalid/stale code (403) from a hard failure (undefined, on
 *  a network-level fetch rejection). */
export async function respondToApplyApproval(
  verdictId: string,
  approvalId: string,
  outcome: 'approve' | 'reject',
  confirmationCode: string,
): Promise<{ accepted: true } | { error: string } | undefined> {
  let res: Response;
  try {
    res = await fetch(`/api/verdicts/${verdictId}/apply/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId, outcome, confirmationCode }),
    });
  } catch {
    return undefined;
  }
  let body: { error?: string; accepted?: true };
  try {
    body = await res.json();
  } catch {
    // REM-FIX cycle 9, Fix 2 (HIGH): see matching comment in applyVerdict() above -- same
    // "never throws" contract applies here.
    return undefined;
  }
  if (!res.ok) return { error: body.error! };
  return body as { accepted: true };
}
