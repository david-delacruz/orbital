import type { Verdict } from '@orbital/core';

export interface SlackDeliveryOpts {
  webhookUrl: string;
  uiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface DeliveryResult {
  ok: boolean;
  error?: string;
}

/** 10s cap on outbound delivery requests (Slack/webhook) so a hung endpoint can never stall a
 *  run indefinitely -- plain fetch has no default timeout. */
const DELIVERY_TIMEOUT_MS = 10_000;

function renderSlackText(verdict: Verdict, uiBaseUrl?: string): string {
  const link = uiBaseUrl
    ? `${uiBaseUrl}/verdicts/${verdict.id}`
    : `(no UI configured) verdict id: ${verdict.id}`;
  return `*[${verdict.severity}] ${verdict.title}*\n${verdict.whatHappened}\n${link}`;
}

/**
 * POSTs a verdict rendered as Slack incoming-webhook text (+ UI deep link) to a
 * configured, operator-supplied webhook URL (Helm `values.yaml`, not end-user input). Never
 * throws -- network failures and non-2xx responses both resolve to `{ ok: false, error }` so a
 * delivery failure can never crash the caller's run loop (P3.5 wires this into
 * `RunResult.deliveryFailures`, not a thrown exception).
 */
export async function deliverToSlack(verdict: Verdict, opts: SlackDeliveryOpts): Promise<DeliveryResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(opts.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: renderSlackText(verdict, opts.uiBaseUrl) }),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `Slack webhook responded ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
