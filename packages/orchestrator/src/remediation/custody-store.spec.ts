import { describe, test, expect, vi } from 'vitest';
import type { ApprovalRequest, NotificationSink } from '@orbital/core';
import {
  CustodyCapturingNotificationSink, ResolutionChannelTracker, ConfirmationCodeStore,
} from './custody-store.js';

function fakeRequest(id: string): ApprovalRequest & { callbackToken: string } {
  return {
    id, decision: { tool: 'remediation.delete_resource', args: {} }, timeoutMs: 1000,
    callbackToken: 'real-token-123',
  };
}

describe('CustodyCapturingNotificationSink', () => {
  test('notify() forwards the exact unmodified request to inner.notify()', async () => {
    const inner: NotificationSink = { notify: vi.fn().mockResolvedValue(undefined) };
    const sink = new CustodyCapturingNotificationSink(inner);
    const request = fakeRequest('a1');

    await sink.notify(request);

    expect(inner.notify).toHaveBeenCalledWith(request);
  });

  test('take() returns the captured token once, then undefined on a second call', async () => {
    const inner: NotificationSink = { notify: vi.fn().mockResolvedValue(undefined) };
    const sink = new CustodyCapturingNotificationSink(inner);
    await sink.notify(fakeRequest('a1'));

    expect(sink.take('a1')).toBe('real-token-123');
    expect(sink.take('a1')).toBeUndefined();
  });

  test('take() on an approvalId that was never notified returns undefined without throwing', () => {
    const inner: NotificationSink = { notify: vi.fn().mockResolvedValue(undefined) };
    const sink = new CustodyCapturingNotificationSink(inner);

    expect(sink.take('never-notified')).toBeUndefined();
  });

  test('discard() removes a captured entry so a subsequent take() returns undefined', async () => {
    const inner: NotificationSink = { notify: vi.fn().mockResolvedValue(undefined) };
    const sink = new CustodyCapturingNotificationSink(inner);
    await sink.notify(fakeRequest('a1'));

    sink.discard('a1');

    expect(sink.take('a1')).toBeUndefined();
  });

  test('discard() on an approvalId that was never notified is a safe no-op', () => {
    const inner: NotificationSink = { notify: vi.fn().mockResolvedValue(undefined) };
    const sink = new CustodyCapturingNotificationSink(inner);

    expect(() => sink.discard('never-notified')).not.toThrow();
  });
});

describe('ResolutionChannelTracker', () => {
  test('record() then take() returns the recorded channel once, then undefined on a second call', () => {
    const tracker = new ResolutionChannelTracker();
    tracker.record('a1', 'ui');

    expect(tracker.take('a1')).toBe('ui');
    expect(tracker.take('a1')).toBeUndefined();
  });

  test('take() on an unrecorded approvalId returns undefined', () => {
    const tracker = new ResolutionChannelTracker();

    expect(tracker.take('unrecorded')).toBeUndefined();
  });
});

describe('ConfirmationCodeStore', () => {
  test('issue() returns a 64-char hex string (32 bytes)', () => {
    const store = new ConfirmationCodeStore();

    const code = store.issue('a1');

    expect(code).toMatch(/^[0-9a-f]{64}$/);
  });

  test('consumeIfValid() with the correct code returns true, and a second call with the same code returns false (consumed)', () => {
    const store = new ConfirmationCodeStore();
    const code = store.issue('a1');

    expect(store.consumeIfValid('a1', code)).toBe(true);
    expect(store.consumeIfValid('a1', code)).toBe(false);
  });

  test('a wrong code returns false, but a subsequent call with the correct code still returns true (no lockout)', () => {
    const store = new ConfirmationCodeStore();
    const code = store.issue('a1');

    expect(store.consumeIfValid('a1', 'totally-wrong-code')).toBe(false);
    expect(store.consumeIfValid('a1', code)).toBe(true);
  });

  test('consumeIfValid() for an approvalId that was never issued a code returns false without throwing', () => {
    const store = new ConfirmationCodeStore();

    expect(store.consumeIfValid('never-issued', 'anything')).toBe(false);
  });

  test('consumeIfValid() with provided: undefined returns false without throwing', () => {
    const store = new ConfirmationCodeStore();
    store.issue('a1');

    expect(store.consumeIfValid('a1', undefined)).toBe(false);
  });

  test('discard() removes an issued code so a subsequent consumeIfValid() with the correct code returns false', () => {
    const store = new ConfirmationCodeStore();
    const code = store.issue('a1');

    store.discard('a1');

    expect(store.consumeIfValid('a1', code)).toBe(false);
  });

  test('discard() on an approvalId that was never issued a code is a safe no-op', () => {
    const store = new ConfirmationCodeStore();

    expect(() => store.discard('never-issued')).not.toThrow();
  });
});
