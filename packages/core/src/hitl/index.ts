// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/hitl/src/index.ts
/**
 * packages/hitl/src/index.ts
 *
 * Public API for @shield/hitl
 */

export { InMemoryApprovalBroker } from './broker';
export type {
  ApprovalBroker,
  ApprovalRequest,
  ApprovalOutcome,
  ApprovalDecisionContext,
  NotificationSink,
} from './types';
export { WebhookNotificationSink } from './webhook-notification-sink';
export type { WebhookNotificationSinkConfig } from './webhook-notification-sink';
export * from './approval-log.js';
