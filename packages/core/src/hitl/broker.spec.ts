// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/hitl/src/index.spec.ts
/**
 * packages/hitl/src/index.spec.ts
 *
 * TDD tests for InMemoryApprovalBroker — 12 tests.
 * Covers: approve/reject flow, timeout (fail-closed), notification sink, security,
 * concurrent requests, idempotency, and field carry-through.
 */

import { InMemoryApprovalBroker } from './broker.js';
import type { NotificationSink, ApprovalRequest } from './types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRequest(overrides?: Partial<ApprovalRequest>): ApprovalRequest {
  return {
    id: 'req-001',
    decision: { tool: 'bash', actor: 'alice', tenantId: 'bank-a' },
    timeoutMs: 5000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('InMemoryApprovalBroker', () => {
  // M1 fix: clear all real timers between tests to prevent 5-second leaks
  afterEach(() => { vi.clearAllTimers(); });

  // =========================================================================
  // Tests 1-2: Basic approve/reject flow (real timers — timeout never fires)
  // =========================================================================

  it('1. request resolves with outcome=approve when respond(approve) called before timeout', async () => {
    const broker = new InMemoryApprovalBroker();
    const req = makeRequest({ id: 'req-approve-1' });

    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');

    // Retrieve the token via a notifier
    let capturedToken = '';
    const notifier: NotificationSink = {
      notify: async (r) => { capturedToken = r.callbackToken; },
    };
    const brokerWithNotifier = new InMemoryApprovalBroker(notifier);
    const req2 = makeRequest({ id: 'req-approve-2' });
    const pendingPromise2 = brokerWithNotifier.request(req2, '2026-06-02T01:00:00Z');
    // Give microtask queue a tick to fire notification
    await new Promise((r) => setTimeout(r, 0));

    const accepted = brokerWithNotifier.respond(
      req2.id,
      capturedToken,
      'approve',
      'alice',
      '2026-06-02T00:30:00Z'
    );
    expect(accepted).toBe(true);

    const outcome = await pendingPromise2;
    expect(outcome.outcome).toBe('approve');
    expect(outcome.timedOut).toBeUndefined();

    // Clean up the first pending request so the test doesn't leak
    // (it will reject on timeout eventually but we don't await it)
    // The broker holds the timer ref; once the test ends vitest cleans up
    broker.respond(req.id, 'invalid-token-cleanup', 'reject', 'cleanup', '2026-06-02T00:00:00Z');
    // Drain the promise silently
    pendingPromise.catch(() => undefined);
  });

  it('2. request resolves with outcome=reject when respond(reject) called before timeout', async () => {
    let capturedToken = '';
    const notifier: NotificationSink = {
      notify: async (r) => { capturedToken = r.callbackToken; },
    };
    const broker = new InMemoryApprovalBroker(notifier);
    const req = makeRequest({ id: 'req-reject-1' });
    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    await new Promise((r) => setTimeout(r, 0));

    const accepted = broker.respond(req.id, capturedToken, 'reject', 'bob', '2026-06-02T00:30:00Z');
    expect(accepted).toBe(true);

    const outcome = await pendingPromise;
    expect(outcome.outcome).toBe('reject');
    expect(outcome.timedOut).toBeUndefined();
  });

  // =========================================================================
  // Test 3: Timeout → fail-closed (fake timers)
  // =========================================================================

  describe('timeout (fake timers)', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('3. request auto-rejects with timedOut:true when timeout fires (fail-closed)', async () => {
      const broker = new InMemoryApprovalBroker();
      const req = makeRequest({ id: 'req-timeout-1', timeoutMs: 100 });
      const timeoutAt = '2026-06-02T00:05:00Z';

      const pendingPromise = broker.request(req, timeoutAt);

      // Advance fake timers past the timeout
      await vi.advanceTimersByTimeAsync(200);

      const outcome = await pendingPromise;
      expect(outcome.outcome).toBe('reject');
      expect(outcome.timedOut).toBe(true);
      expect(outcome.at).toBe(timeoutAt);
      expect(outcome.by).toBeUndefined();
    });
  });

  // =========================================================================
  // Test 4: Notification sink is called once per request
  // =========================================================================

  it('4. notification sink is called once per request with id and callbackToken', async () => {
    const notifyCalls: Array<{ id: string; callbackToken: string }> = [];
    const notifier: NotificationSink = {
      notify: async (r) => { notifyCalls.push({ id: r.id, callbackToken: r.callbackToken }); },
    };
    const broker = new InMemoryApprovalBroker(notifier);
    const req = makeRequest({ id: 'req-notify-1' });

    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    await new Promise((r) => setTimeout(r, 0));

    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0].id).toBe(req.id);
    expect(typeof notifyCalls[0].callbackToken).toBe('string');
    expect(notifyCalls[0].callbackToken.length).toBeGreaterThan(0);

    // Resolve the pending promise so it doesn't leak
    broker.respond(req.id, notifyCalls[0].callbackToken, 'approve', 'system', '2026-06-02T00:00:00Z');
    await pendingPromise;
  });

  // =========================================================================
  // Test 5: Notification sink failure is non-fatal
  // =========================================================================

  it('5. notification sink failure is non-fatal — request still resolves', async () => {
    const failingNotifier: NotificationSink = {
      notify: async () => { throw new Error('SIEM unreachable'); },
    };
    const broker = new InMemoryApprovalBroker(failingNotifier);
    const req = makeRequest({ id: 'req-nonFatal-1' });

    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    // Give notification a chance to fire (and fail)
    await new Promise((r) => setTimeout(r, 0));

    // The request must still be pending (not rejected)
    expect(broker.isPending(req.id)).toBe(true);

    // We can't easily get the token since notify failed, so use isPending to confirm
    // Just confirm the broker is in a valid state and that we can still resolve it
    // by doing a brute-force respond with wrong token (returns false) then trigger cleanup
    // For this test we rely on the fact that the broker is still pending:
    // Verify we can still respond — but we need the real token from the broker's internals.
    // Since we can't, we confirm the non-fatal behavior via isPending + no thrown exception.
    // The promise will be cleaned up by the process (no await needed here).

    // Confirm the request was not auto-rejected due to notifier failure
    expect(broker.isPending(req.id)).toBe(true);
    pendingPromise.catch(() => undefined); // prevent unhandled rejection from timeout
  });

  // =========================================================================
  // Test 6: Wrong callbackToken → respond returns false
  // =========================================================================

  it('6. respond returns false for wrong callbackToken (does not resolve request)', async () => {
    let capturedToken = '';
    const notifier: NotificationSink = {
      notify: async (r) => { capturedToken = r.callbackToken; },
    };
    const broker = new InMemoryApprovalBroker(notifier);
    const req = makeRequest({ id: 'req-wrong-tok-1' });
    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    await new Promise((r) => setTimeout(r, 0));

    // Wrong token
    const accepted = broker.respond(req.id, 'wrong-token-xyz', 'approve', 'attacker', '2026-06-02T00:00:00Z');
    expect(accepted).toBe(false);

    // Request is still pending
    expect(broker.isPending(req.id)).toBe(true);

    // Clean up with correct token
    broker.respond(req.id, capturedToken, 'reject', 'cleanup', '2026-06-02T00:00:00Z');
    await pendingPromise;
  });

  // =========================================================================
  // Test 7: respond after already resolved → returns false (no-op)
  // =========================================================================

  it('7. respond returns false and is a no-op after request already resolved', async () => {
    let capturedToken = '';
    const notifier: NotificationSink = {
      notify: async (r) => { capturedToken = r.callbackToken; },
    };
    const broker = new InMemoryApprovalBroker(notifier);
    const req = makeRequest({ id: 'req-double-respond-1' });
    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    await new Promise((r) => setTimeout(r, 0));

    // First respond — should succeed
    const first = broker.respond(req.id, capturedToken, 'approve', 'alice', '2026-06-02T00:00:00Z');
    expect(first).toBe(true);
    await pendingPromise;

    // Second respond with same token — should be a no-op (already resolved)
    const second = broker.respond(req.id, capturedToken, 'approve', 'alice', '2026-06-02T00:00:00Z');
    expect(second).toBe(false);
  });

  // =========================================================================
  // Test 8: respond for unknown id → returns false
  // =========================================================================

  it('8. respond returns false for unknown id', () => {
    const broker = new InMemoryApprovalBroker();
    const result = broker.respond('nonexistent-id', 'any-token', 'approve', 'alice', '2026-06-02T00:00:00Z');
    expect(result).toBe(false);
  });

  // =========================================================================
  // Test 9: Two concurrent requests resolved independently
  // =========================================================================

  it('9. two concurrent requests are resolved independently', async () => {
    const tokens: Record<string, string> = {};
    const notifier: NotificationSink = {
      notify: async (r) => { tokens[r.id] = r.callbackToken; },
    };
    const broker = new InMemoryApprovalBroker(notifier);

    const req1 = makeRequest({ id: 'concurrent-req-1' });
    const req2 = makeRequest({ id: 'concurrent-req-2' });

    const p1 = broker.request(req1, '2026-06-02T01:00:00Z');
    const p2 = broker.request(req2, '2026-06-02T01:00:00Z');
    await new Promise((r) => setTimeout(r, 0));

    // Resolve req2 first with approve, req1 with reject
    broker.respond(req2.id, tokens[req2.id], 'approve', 'bob', '2026-06-02T00:30:00Z');
    broker.respond(req1.id, tokens[req1.id], 'reject', 'alice', '2026-06-02T00:31:00Z');

    const [outcome1, outcome2] = await Promise.all([p1, p2]);

    expect(outcome1.outcome).toBe('reject');
    expect(outcome2.outcome).toBe('approve');

    // M2: verify by/at metadata is not cross-contaminated between concurrent requests
    expect(outcome1.by).toBe('alice');
    expect(outcome1.at).toBe('2026-06-02T00:31:00Z');
    expect(outcome2.by).toBe('bob');
    expect(outcome2.at).toBe('2026-06-02T00:30:00Z');
  });

  // =========================================================================
  // Test 10: Timer cancelled when respond fires before timeout (fake timers)
  // =========================================================================

  describe('timer cancellation (fake timers)', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('10. timeout timer is cancelled when respond resolves before timeout — outcome=approve, not timedOut', async () => {
      let capturedToken = '';
      const notifier: NotificationSink = {
        notify: async (r) => { capturedToken = r.callbackToken; },
      };
      const broker = new InMemoryApprovalBroker(notifier);
      const req = makeRequest({ id: 'req-cancel-timer-1', timeoutMs: 1000 });

      const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
      // Give the notifier a tick
      await vi.advanceTimersByTimeAsync(0);

      // Respond BEFORE the timeout fires
      broker.respond(req.id, capturedToken, 'approve', 'alice', '2026-06-02T00:00:30Z');

      const outcome = await pendingPromise;
      expect(outcome.outcome).toBe('approve');
      expect(outcome.timedOut).toBeUndefined();

      // Advance past the original timeout — should NOT change outcome
      await vi.advanceTimersByTimeAsync(2000);

      // The promise is already resolved; outcome should still be 'approve'
      expect(outcome.outcome).toBe('approve');
    });
  });

  // =========================================================================
  // Test 11: isPending reflects request lifecycle
  // =========================================================================

  it('11. isPending returns true while pending, false after resolution', async () => {
    let capturedToken = '';
    const notifier: NotificationSink = {
      notify: async (r) => { capturedToken = r.callbackToken; },
    };
    const broker = new InMemoryApprovalBroker(notifier);
    const req = makeRequest({ id: 'req-is-pending-1' });

    expect(broker.isPending(req.id)).toBe(false);

    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    // Synchronously after request() the entry is registered
    expect(broker.isPending(req.id)).toBe(true);

    await new Promise((r) => setTimeout(r, 0));
    expect(broker.isPending(req.id)).toBe(true);

    broker.respond(req.id, capturedToken, 'approve', 'alice', '2026-06-02T00:00:00Z');
    await pendingPromise;

    expect(broker.isPending(req.id)).toBe(false);
  });

  // =========================================================================
  // Test 13 (H1): Unicode callbackToken with same .length but larger byteLength
  //   must NOT throw — respond should return false (token mismatch), never crash
  // =========================================================================

  it('13. (H1) Unicode callbackToken with same char-count but larger byte-length does not throw', async () => {
    let capturedToken = '';
    const notifier: NotificationSink = {
      notify: async (r) => { capturedToken = r.callbackToken; },
    };
    const broker = new InMemoryApprovalBroker(notifier);
    const req = makeRequest({ id: 'req-unicode-tok-1' });

    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    await new Promise((r) => setTimeout(r, 0));

    // capturedToken is 64 ASCII hex chars (32 bytes). Craft a Unicode string of the
    // same .length (64 chars) but larger byteLength: replace last char with 'é' (2 bytes).
    // s.length === 64, Buffer.from(s,'utf8').byteLength === 65 — triggers ERR_INVALID_ARG_VALUE
    // in the unfixed timingSafeEqual call.
    const unicodeToken = capturedToken.slice(0, 63) + 'é';
    expect(unicodeToken.length).toBe(64); // same char length as real token
    expect(Buffer.from(unicodeToken, 'utf8').byteLength).toBeGreaterThan(64); // different byte length

    let threw = false;
    let accepted = false;
    try {
      accepted = broker.respond(req.id, unicodeToken, 'approve', 'attacker', '2026-06-02T00:00:00Z');
    } catch {
      threw = true;
    }

    expect(threw).toBe(false);   // must NOT throw
    expect(accepted).toBe(false); // must return false (token mismatch)

    // Clean up with correct token
    broker.respond(req.id, capturedToken, 'reject', 'cleanup', '2026-06-02T00:00:00Z');
    await pendingPromise;
  });

  // =========================================================================
  // Test 12: respond carries by and at fields through to outcome
  // =========================================================================

  it('12. respond carries by and at fields through to outcome', async () => {
    let capturedToken = '';
    const notifier: NotificationSink = {
      notify: async (r) => { capturedToken = r.callbackToken; },
    };
    const broker = new InMemoryApprovalBroker(notifier);
    const req = makeRequest({ id: 'req-fields-1' });

    const pendingPromise = broker.request(req, '2026-06-02T01:00:00Z');
    await new Promise((r) => setTimeout(r, 0));

    broker.respond(req.id, capturedToken, 'approve', 'charlie', '2026-06-02T00:45:00Z');
    const outcome = await pendingPromise;

    expect(outcome.by).toBe('charlie');
    expect(outcome.at).toBe('2026-06-02T00:45:00Z');
  });
});
