import type { Verdict } from '@orbital/core';
import type { DeliveryResult } from './slack.js';
import { formatFetchError } from './http-error.js';

export interface WebhookDeliveryOpts {
  url: string;
  fetchImpl?: typeof fetch;
}

/** 10s cap on outbound delivery requests -- same rationale as slack.ts's own constant, kept
 *  local (not shared) since the two files are independently, deliberately parallelizable. */
const DELIVERY_TIMEOUT_MS = 10_000;

/**
 * POSTs the full verdict JSON to a configured, operator-supplied generic webhook URL (Helm
 * `values.yaml`, not end-user input). Never throws -- network failures and non-2xx responses
 * both resolve to `{ ok: false, error }`, matching deliverToSlack()'s contract so P3.5's run
 * loop can treat both delivery channels identically.
 */
export async function deliverToWebhook(verdict: Verdict, opts: WebhookDeliveryOpts): Promise<DeliveryResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(opts.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(verdict),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `Webhook responded ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: formatFetchError(err) };
  }
}
