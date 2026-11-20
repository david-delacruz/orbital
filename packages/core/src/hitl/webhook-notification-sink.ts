// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/hitl/src/webhook-notification-sink.ts
/**
 * packages/hitl/src/webhook-notification-sink.ts
 *
 * WebhookNotificationSink — first concrete NotificationSink implementation.
 *
 * Posts the raw ApprovalRequest (+ callbackToken) as JSON to an
 * operator-configured webhook URL. The receiving endpoint is responsible for
 * surfacing the request to a human and calling back into
 * `POST /api/v1/approvals/:id` with the `callbackToken` to resolve it — the
 * payload here IS that callback contract, verbatim, not a derived summary.
 *
 * SSRF posture (per this session's OX guideline, javascript-ssrf-prevention:
 * "validate user-controlled URLs against a hostname allowlist before making
 * fetch/axios/HTTP requests"): that mitigation targets URLs an *attacker* can
 * influence on a per-request basis. The URL here is not that — it is a fixed
 * value supplied once, at construction time, by whoever deploys and
 * configures SHIELD (the same trust level as `SHIELD_APPROVAL_TOKEN` /
 * `SHIELD_RELOAD_TOKEN` or `HardenedGatewayConfig.trustStorePath`). No
 * end user or agent request can change it at runtime. A hostname allowlist
 * would add operational friction (every legitimate webhook receiver would
 * need pre-listing) without closing any real attack surface, since there is
 * no untrusted-input path into this URL. Accordingly, no allowlist is
 * enforced here.
 *
 * What IS enforced, as basic configuration-error defense-in-depth (guards a
 * copy/paste mistake, not an attack): the URL must parse and must be
 * `http:`/`https:` — see the constructor.
 *
 * Fire-and-forget semantics belong to the caller: `InMemoryApprovalBroker`
 * already wraps `notify()` in a non-fatal `.catch()` per its own doc comment
 * ("SIEM/audit non-blocking: notification failures are non-fatal"). This
 * sink's own `notify()` does not swallow failures — it propagates them as a
 * rejected promise, so the broker's existing catch is the single place that
 * handles non-fatal logging. Duplicating that here would hide failures from
 * the broker's own observability path.
 */
import type { ApprovalRequest, NotificationSink } from './types';

export interface WebhookNotificationSinkConfig {
  /** Destination URL for the approval-request webhook. Must be http(s). Operator-configured — never runtime/per-request input. */
  url: string;
  /** Extra headers sent with every notification (e.g. an auth token expected by the receiving webhook). */
  headers?: Record<string, string>;
}

export class WebhookNotificationSink implements NotificationSink {
  private readonly url: string;
  private readonly headers: Record<string, string>;

  constructor(config: WebhookNotificationSinkConfig) {
    let parsed: URL;
    try {
      parsed = new URL(config.url);
    } catch (err) {
      throw new Error(
        `WebhookNotificationSink: invalid webhook URL "${config.url}"`,
        { cause: err }
      );
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `WebhookNotificationSink: webhook URL must use http or https (got "${parsed.protocol}")`
      );
    }
    this.url = config.url;
    this.headers = config.headers ?? {};
  }

  /**
   * POST the raw approval request (tool, threatId, args, callbackToken, ...)
   * as JSON. Throws (rejects) on network failure or a non-2xx response —
   * the caller (InMemoryApprovalBroker) treats notification failure as
   * non-fatal and catches it there; this method must not swallow the error
   * itself or that non-fatal logging path never fires.
   */
  async notify(request: ApprovalRequest & { callbackToken: string }): Promise<void> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.headers,
      },
      body: JSON.stringify(request),
    });

    if (!res.ok) {
      throw new Error(
        `WebhookNotificationSink: webhook responded with non-2xx status ${res.status}`
      );
    }
  }
}
