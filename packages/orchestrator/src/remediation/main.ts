import { fileURLToPath } from 'node:url';
import { InMemoryApprovalBroker, WebhookNotificationSink, type NotificationSink } from '@orbital/core';
import { createRemediationKubeClients } from './kube-client.js';
import { RemoteAuditAppender } from './audit-client.js';
import { SlackNotificationSink } from './slack-notification-sink.js';
import { CustodyCapturingNotificationSink, ResolutionChannelTracker, ConfirmationCodeStore } from './custody-store.js';
import { createRemediationHttpServer } from './http-server.js';
import { optionalNumericEnv } from '../load-config.js';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing required env var: ${name}`);
  return value;
}

/**
 * A fan-out NotificationSink that dispatches to every configured channel (Slack and/or a
 * generic webhook) concurrently via Promise.allSettled -- a failure in one channel must not
 * prevent the other from being attempted, matching the run loop's own delivery-failure-isolation
 * convention elsewhere in this package.
 */
class FanOutNotificationSink implements NotificationSink {
  constructor(private readonly sinks: NotificationSink[]) {}
  async notify(request: Parameters<NotificationSink['notify']>[0]): Promise<void> {
    const results = await Promise.allSettled(this.sinks.map((sink) => sink.notify(request)));
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('[remediation] a notification channel failed (non-fatal):', result.reason);
      }
    }
  }
}

async function main(): Promise<void> {
  const { rbac } = createRemediationKubeClients();
  const auditAppender = new RemoteAuditAppender(requiredEnv('ORBITAL_ORCHESTRATOR_INTERNAL_BASE_URL'));

  const slackWebhookUrl = process.env.ORBITAL_SLACK_WEBHOOK_URL;
  const approvalWebhookUrl = process.env.ORBITAL_APPROVAL_WEBHOOK_URL;
  const uiBaseUrl = process.env.ORBITAL_UI_BASE_URL;
  const sinks: NotificationSink[] = [];
  if (slackWebhookUrl) sinks.push(new SlackNotificationSink({ webhookUrl: slackWebhookUrl, uiBaseUrl }));
  if (approvalWebhookUrl) sinks.push(new WebhookNotificationSink({ url: approvalWebhookUrl }));
  const fanOutSink = new FanOutNotificationSink(sinks);

  // The one load-bearing wiring change that makes token custody exist at all: the broker is
  // constructed with the WRAPPER, never the raw fan-out sink, so every real callbackToken is
  // captured server-side at the moment it is produced.
  const custodySink = new CustodyCapturingNotificationSink(fanOutSink);
  const broker = new InMemoryApprovalBroker(custodySink);
  const resolutionChannels = new ResolutionChannelTracker();
  const confirmationCodes = new ConfirmationCodeStore();

  const server = createRemediationHttpServer({
    broker, auditAppender, rbac, now: () => new Date().toISOString(),
    resolutionChannels, confirmationCodes, custodySink,
  });

  const port = optionalNumericEnv('ORBITAL_REMEDIATION_PORT', 8090);
  server.listen(port, () => {
    console.log(`[remediation-executor] listening on port ${port}`);
  });
}

// ESM equivalent of the CommonJS `require.main === module` guard: only auto-run main() when
// this file is the process's actual entrypoint, not when it's imported by a spec file.
const isMainModule = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  main().catch((err) => {
    console.error('[remediation-executor] fatal startup error:', err);
    process.exit(1);
  });
}
