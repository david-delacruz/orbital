import * as crypto from 'node:crypto';
import type { ApprovalRequest, NotificationSink } from '@orbital/core';

/** Captures a private copy of each request's real callbackToken, server-side, at the one moment
 *  the broker ever produces it (inside notify()). Lets the UI's token-free confirm/reject path
 *  resolve a pending approval without the raw token ever reaching server or the browser. The
 *  wrapped `inner` sink (Slack/webhook fan-out) still receives the unmodified request/token. */
export class CustodyCapturingNotificationSink implements NotificationSink {
  private readonly custody = new Map<string, string>(); // approvalId -> callbackToken
  constructor(private readonly inner: NotificationSink) {}
  async notify(request: ApprovalRequest & { callbackToken: string }): Promise<void> {
    this.custody.set(request.id, request.callbackToken);
    return this.inner.notify(request);
  }
  /** Single-use: deletes on read whether or not the caller's subsequent broker.respond() call
   *  actually succeeds, matching the broker's own single-resolution guarantee. */
  take(approvalId: string): string | undefined {
    const token = this.custody.get(approvalId);
    this.custody.delete(approvalId);
    return token;
  }
  /** Cleanup alias for take() for call sites that only need the entry gone, not the token
   *  itself (e.g. once an approval has resolved via any surface). Same delete-on-read behavior
   *  as take(); safe no-op if the entry is already gone or was never captured. */
  discard(approvalId: string): void {
    this.take(approvalId);
  }
}

/** Tracks which surface (UI vs. Slack/webhook) resolved a given pending approval, purely for
 *  the evidence log's new `channel` field -- InMemoryApprovalBroker's own ApprovalOutcome has no
 *  channel concept, so approval-flow.ts's resolution continuation can't derive it from the
 *  outcome alone. Whichever HTTP route calls broker.respond() records the channel here FIRST;
 *  the continuation reads it back once, then clears it. */
export class ResolutionChannelTracker {
  private readonly channels = new Map<string, 'ui' | 'external'>();
  record(approvalId: string, channel: 'ui' | 'external'): void {
    this.channels.set(approvalId, channel);
  }
  take(approvalId: string): 'ui' | 'external' | undefined {
    const channel = this.channels.get(approvalId);
    this.channels.delete(approvalId);
    return channel;
  }
}

/** A short-lived, single-use secret, independent of the broker's own callbackToken, proving the
 *  caller resolving an approval is the same party that made the original /apply request --
 *  narrows the network-reachability-only gap the token-custody fix above otherwise leaves open,
 *  without building session-based auth. */
export class ConfirmationCodeStore {
  private readonly codes = new Map<string, string>(); // approvalId -> confirmationCode
  issue(approvalId: string): string {
    const code = crypto.randomBytes(32).toString('hex'); // same entropy as callbackToken
    this.codes.set(approvalId, code);
    return code;
  }
  /** Deliberately NOT the same shape as take() above: deletes ONLY on a genuine match. A wrong
   *  guess must not consume the real code, or one unauthenticated wrong guess could permanently
   *  lock the legitimate requester out of their own pending approval. */
  consumeIfValid(approvalId: string, provided: string | undefined): boolean {
    const stored = this.codes.get(approvalId);
    if (!stored || !provided) return false;
    const a = Buffer.from(stored, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    const matches = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (matches) this.codes.delete(approvalId);
    return matches;
  }
  /** Unconditional cleanup, unlike consumeIfValid(): removes the issued code for an approvalId
   *  regardless of whether it was ever consumed (e.g. once an approval resolves via a
   *  non-UI path, so the entry doesn't leak in this long-lived process). Safe no-op if the
   *  entry is already gone or was never issued. */
  discard(approvalId: string): void {
    this.codes.delete(approvalId);
  }
}
