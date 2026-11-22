// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/hitl/src/broker.ts
/**
 * packages/hitl/src/broker.ts
 *
 * InMemoryApprovalBroker — SHIELD HITL in-process approval broker.
 *
 * Non-negotiables:
 * - Fail-closed: timeout → reject (never approve)
 * - Authority inversion: broker grants approval based on authenticated human response
 * - No Date.now() in core — timestamps come from callers
 * - Callback token security: crypto-random per-request token, timing-safe comparison
 * - SIEM/audit non-blocking: notification failures are non-fatal
 */

import * as crypto from 'crypto';
import type { ApprovalBroker, ApprovalRequest, ApprovalOutcome, NotificationSink } from './types';

interface PendingEntry {
  resolve: (outcome: ApprovalOutcome) => void;
  token: string;
  timer: ReturnType<typeof setTimeout>;
  resolved: boolean;
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.byteLength !== bufB.byteLength) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class InMemoryApprovalBroker implements ApprovalBroker {
  private readonly pending = new Map<string, PendingEntry>();

  constructor(private readonly notifier?: NotificationSink) {}

  async request(req: ApprovalRequest, timeoutAt: string): Promise<ApprovalOutcome> {
    const token = crypto.randomBytes(32).toString('hex');

    return new Promise<ApprovalOutcome>((resolve) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(req.id);
        if (entry && !entry.resolved) {
          entry.resolved = true;
          this.pending.delete(req.id);
          resolve({ outcome: 'reject', timedOut: true, at: timeoutAt });
        }
      }, req.timeoutMs);

      this.pending.set(req.id, { resolve, token, timer, resolved: false });

      // Fire-and-forget notification — failure is non-fatal
      if (this.notifier) {
        this.notifier.notify({ ...req, callbackToken: token }).catch((err) => {
          console.warn('[SHIELD] ApprovalBroker: notification failed (non-fatal):', err);
        });
      }
    });
  }

  respond(
    id: string,
    callbackToken: string,
    outcome: 'approve' | 'reject',
    by: string,
    at: string
  ): boolean {
    const entry = this.pending.get(id);
    if (!entry || entry.resolved) return false;
    if (!tokensEqual(entry.token, callbackToken)) return false;
    entry.resolved = true;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    entry.resolve({ outcome, by, at });
    return true;
  }

  isPending(id: string): boolean {
    return this.pending.has(id);
  }
}
