import type { ApprovalRequest, NotificationSink } from '@orbital/core';
import { escapeSlackText } from '../delivery/slack.js';

export interface SlackNotificationSinkConfig {
  webhookUrl: string;
  uiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Renders a pending approval request as Slack incoming-webhook text (+ a confirm link the human
 * can click), reusing the SAME plain `{text: ...}` payload shape deliverToSlack() already uses
 * and the SAME escapeSlackText() escaping -- request.decision.tool/args is still
 * cluster-derived (a RemediationAction built from investigation evidence) and must be escaped
 * the same way before it is interpolated into Slack mrkdwn.
 *
 * Throws on a non-2xx response or network failure -- matches WebhookNotificationSink.notify()'s
 * own "propagate, let the broker's existing non-fatal catch handle it" convention
 * (InMemoryApprovalBroker.request() already wraps every notifier.notify() call in a non-fatal
 * .catch()); this sink must not swallow the failure itself or that logging path never fires.
 */
export class SlackNotificationSink implements NotificationSink {
  constructor(private readonly config: SlackNotificationSinkConfig) {}

  async notify(request: ApprovalRequest & { callbackToken: string }): Promise<void> {
    const doFetch = this.config.fetchImpl ?? fetch;
    const tool = escapeSlackText(request.decision.tool);
    const args = escapeSlackText(JSON.stringify(request.decision.args ?? {}));
    const confirmLink = this.config.uiBaseUrl
      ? `${this.config.uiBaseUrl}/api/approvals/${request.id}/confirm?token=${request.callbackToken}`
      : `(no UI configured) approval id: ${request.id}`;
    const text = `*Approval requested: ${tool}*\n${args}\n${confirmLink}`;

    const res = await doFetch(this.config.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      throw new Error(`SlackNotificationSink: Slack webhook responded ${res.status}`);
    }
  }
}
