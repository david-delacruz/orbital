import type { AuditAppender, AuditEntry, AuditEntryInput } from '@orbital/core';

/**
 * `remediation-executor` cannot share the orchestrator's local `emptyDir` evidence log (it runs
 * as a separate Pod), so it calls back into a narrow, NetworkPolicy-scoped internal HTTP
 * endpoint on the existing orchestrator Pod to append every approval-lifecycle event to the SAME
 * hash-chained log. POSTs `input` as JSON to `${baseUrl}/internal/audit-events`.
 *
 * Throws on non-2xx or network failure -- mirrors WebhookNotificationSink.notify()'s own
 * "propagate, let the caller's existing non-fatal catch handle it" convention. The caller here
 * is approval-flow.ts's own call sites (via the local safeAppend() helper), which wrap every
 * call in its own try/catch + console.error so an audit-append failure can never crash the
 * approval flow itself.
 */
export class RemoteAuditAppender implements AuditAppender {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async append(input: AuditEntryInput): Promise<AuditEntry> {
    const res = await this.fetchImpl(`${this.baseUrl}/internal/audit-events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      throw new Error(`RemoteAuditAppender: internal audit-append endpoint responded ${res.status}`);
    }
    return (await res.json()) as AuditEntry;
  }
}
