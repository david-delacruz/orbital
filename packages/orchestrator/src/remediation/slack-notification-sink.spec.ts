import { describe, test, expect, vi } from 'vitest';
import type { ApprovalRequest } from '@orbital/core';
import { SlackNotificationSink } from './slack-notification-sink.js';

function fakeRequest(): ApprovalRequest & { callbackToken: string } {
  return {
    id: 'approval-1',
    decision: {
      tool: 'remediation.delete_resource',
      args: { type: 'DeleteResource', resourceKind: 'RoleBinding', name: 'evil-<binding>', namespace: 'ns1' },
    },
    timeoutMs: 900_000,
    callbackToken: 'real-token-abc',
  };
}

describe('SlackNotificationSink', () => {
  test('POSTs escaped tool/args + a confirm-link into the same plain {text: ...} Slack payload shape as deliverToSlack()', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const sink = new SlackNotificationSink({
      webhookUrl: 'https://hooks.slack.example/T000/B000/xyz',
      uiBaseUrl: 'https://control-room.example',
      fetchImpl,
    });

    await sink.notify(fakeRequest());

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://hooks.slack.example/T000/B000/xyz');
    const body = JSON.parse((options as RequestInit).body as string);
    expect(body).toHaveProperty('text');
    expect(body.text).toContain('remediation.delete_resource');
    // cluster-sourced arg text (resource name) is escaped exactly like deliverToSlack() escapes
    // verdict title/whatHappened -- unescaped `<`/`>` is Slack's own link/mass-mention syntax.
    expect(body.text).toContain('evil-&lt;binding&gt;');
    expect(body.text).not.toContain('evil-<binding>');
    expect(body.text).toContain(
      'https://control-room.example/api/approvals/approval-1/confirm?token=real-token-abc',
    );
  });

  test('throws on a non-2xx response -- matches WebhookNotificationSink.notify()\'s own "propagate, let the broker\'s existing non-fatal catch handle it" convention', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    const sink = new SlackNotificationSink({ webhookUrl: 'https://hooks.slack.example/T000/B000/xyz', fetchImpl });

    await expect(sink.notify(fakeRequest())).rejects.toThrow(/500/);
  });
});
