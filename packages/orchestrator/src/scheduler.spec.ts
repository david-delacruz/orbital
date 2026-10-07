import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventBus, type Sink } from '@ai-craft/agent-observer';
import * as runModule from './run.js';
import * as heartbeatModule from './heartbeat.js';
import { startScheduler, runDeadlineMs, type RetentionConfig } from './scheduler.js';

describe('startScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(heartbeatModule, 'touchHeartbeat').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('calls triggerRun once per interval tick and stop() clears it', async () => {
    const spy = vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const { stop } = startScheduler(1000, {} as never);
    await vi.advanceTimersByTimeAsync(3000);
    expect(spy).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(spy).toHaveBeenCalledTimes(3); // no further calls after stop()
  });

  test('a rejected triggerRun() does not throw out of the interval callback', async () => {
    vi.spyOn(runModule, 'triggerRun').mockRejectedValue(new Error('boom'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { stop } = startScheduler(1000, {} as never);
    await vi.advanceTimersByTimeAsync(1000);
    expect(consoleSpy).toHaveBeenCalled();
    stop();
  });

  test('touches the heartbeat immediately on start and once per subsequent tick', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const { stop } = startScheduler(1000, {} as never, '/fake/heartbeat/path');
    expect(heartbeatModule.touchHeartbeat).toHaveBeenCalledTimes(1);
    expect(heartbeatModule.touchHeartbeat).toHaveBeenCalledWith('/fake/heartbeat/path');
    await vi.advanceTimersByTimeAsync(3000);
    expect(heartbeatModule.touchHeartbeat).toHaveBeenCalledTimes(4); // 1 immediate + 3 ticks
    stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(heartbeatModule.touchHeartbeat).toHaveBeenCalledTimes(4); // no further calls after stop()
  });

  test('calls rotateIfExpired and actually prunes an expired archived segment once per tick when retention.maxAgeMs > 0', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const auditLogPath = path.join(os.tmpdir(), `orbital-scheduler-retention-test-${Date.now()}-${Math.random()}.jsonl`);
    const expiredSegment = `${auditLogPath}.old.rotated.jsonl`;
    const oldTimestamp = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString(); // 100 days ago
    fs.writeFileSync(expiredSegment, JSON.stringify({
      seq: 1, hash: 'h', prevHash: 'p', timestamp: oldTimestamp, actor: 'a', tool: 't', args: {}, decision: 'log',
    }) + '\n');
    const rotateSpy = vi.fn().mockResolvedValue({ rotated: false });
    const fakeConfig = { store: { rotateIfExpired: rotateSpy } } as never;

    const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
      auditLogPath, maxAgeMs: 1000 * 60 * 60 * 24 * 90, // 90-day threshold
    });
    await vi.advanceTimersByTimeAsync(1000);
    stop();

    expect(rotateSpy).toHaveBeenCalledWith(1000 * 60 * 60 * 24 * 90);
    expect(fs.existsSync(expiredSegment)).toBe(false); // the real pruneExpiredSegments() actually deleted it
  });

  test('never touches rotateIfExpired or any archived segment when retention.maxAgeMs<=0 (default)', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const rotateSpy = vi.fn().mockResolvedValue({ rotated: false });
    const { stop } = startScheduler(1000, { store: { rotateIfExpired: rotateSpy } } as never); // no retention param -- defaults to maxAgeMs:0
    await vi.advanceTimersByTimeAsync(2000);
    expect(rotateSpy).not.toHaveBeenCalled();
    stop();
  });

  test('a synchronous throw before runRetentionSweep\'s own try block does not escape as an unhandled promise rejection', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let unhandled: unknown;
    const onUnhandledRejection = (reason: unknown): void => { unhandled = reason; };
    process.on('unhandledRejection', onUnhandledRejection);

    // A retention config whose maxAgeMs getter throws synchronously -- this fires before
    // runRetentionSweep's own try block even executes.
    const throwingRetention = {
      auditLogPath: '/tmp/does-not-matter.jsonl',
      get maxAgeMs(): number { throw new Error('boom-sync-before-try'); },
    } as unknown as RetentionConfig;

    const { stop } = startScheduler(1000, {} as never, '/fake/heartbeat', throwingRetention);
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    process.off('unhandledRejection', onUnhandledRejection);

    expect(unhandled).toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith('[orchestrator] retention sweep failed:', expect.any(Error));
  });

  test('a rejected rotateIfExpired() does not throw out of the interval callback', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakeConfig = { store: { rotateIfExpired: vi.fn().mockRejectedValue(new Error('disk error')) } } as never;
    const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
      auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-retention-does-not-exist.jsonl'), maxAgeMs: 1,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(consoleSpy).toHaveBeenCalled();
    stop();
  });

  test('publishes an error event on config.runObserver.bus (Prometheus visibility) when the retention sweep fails', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bus = new EventBus();
    const fakeSink: Sink = { onEvent: vi.fn() };
    bus.register(fakeSink);
    const fakeConfig = {
      store: { rotateIfExpired: vi.fn().mockRejectedValue(new Error('disk error')) },
      runObserver: { bus, session: {} as never, prometheus: {} as never },
    } as never;

    const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
      auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-retention-metrics-test.jsonl'), maxAgeMs: 1,
    });
    await vi.advanceTimersByTimeAsync(1000);
    stop();

    expect(fakeSink.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'error', error: expect.objectContaining({ message: 'disk error' }) }),
    );
  });

  test('does not throw when config.runObserver is undefined and the retention sweep fails', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakeConfig = { store: { rotateIfExpired: vi.fn().mockRejectedValue(new Error('disk error')) } } as never; // no runObserver
    const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
      auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-retention-no-observer-test.jsonl'), maxAgeMs: 1,
    });
    await vi.advanceTimersByTimeAsync(1000); // must not reject / throw
    stop();
    expect(consoleSpy).toHaveBeenCalled();
  });

  test('throttles the actual sweep to at most once per minSweepIntervalMs, independent of the (shorter) tick interval', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const rotateSpy = vi.fn().mockResolvedValue({ rotated: false });
    const fakeConfig = { store: { rotateIfExpired: rotateSpy } } as never;

    // 1000ms ticks, but sweeps throttled to at most once per 5000ms.
    const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
      auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-retention-throttle-test.jsonl'),
      maxAgeMs: 1000 * 60 * 60 * 24 * 90,
      minSweepIntervalMs: 5000,
    });

    await vi.advanceTimersByTimeAsync(3000); // 3 ticks: t=1000,2000,3000 -- only the first should actually sweep
    expect(rotateSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3000); // t=6000 -- now >=5000ms since the first sweep, should sweep again
    expect(rotateSpy).toHaveBeenCalledTimes(2);

    stop();
  });

  test('does not leak lastSweepAt state across separate startScheduler() invocations', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const retention: RetentionConfig = {
      auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-retention-no-leak-test.jsonl'),
      maxAgeMs: 1000 * 60 * 60 * 24 * 90,
      minSweepIntervalMs: 5000,
    };

    const rotateSpyA = vi.fn().mockResolvedValue({ rotated: false });
    const { stop: stopA } = startScheduler(1000, { store: { rotateIfExpired: rotateSpyA } } as never, '/fake/heartbeat', retention);
    await vi.advanceTimersByTimeAsync(1000); // first instance sweeps once
    expect(rotateSpyA).toHaveBeenCalledTimes(1);
    stopA();

    // A brand-new startScheduler() call, immediately after (no real time has passed), must sweep
    // on its own first tick -- it must not inherit instance A's lastSweepAt.
    const rotateSpyB = vi.fn().mockResolvedValue({ rotated: false });
    const { stop: stopB } = startScheduler(1000, { store: { rotateIfExpired: rotateSpyB } } as never, '/fake/heartbeat', retention);
    await vi.advanceTimersByTimeAsync(1000);
    expect(rotateSpyB).toHaveBeenCalledTimes(1);
    stopB();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX HIGH (network-orbit REM-FIX finding 1): two independent startScheduler() calls in
  // the same process (one per orbit, see main.ts's two runInitialAndSchedule() call sites) used
  // to each build their OWN closure-scoped sweepState -- so each throttled its OWN sweep
  // independently, doubling the real sweep frequency against the shared evidence log/audit
  // store. Passing an externally-owned sweepState object lets two callers share one throttle.
  // ---------------------------------------------------------------------------
  test('shares sweep throttling across two startScheduler() instances when passed the same externally-owned sweepState object', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const retention: RetentionConfig = {
      auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-shared-sweep-test.jsonl'),
      maxAgeMs: 1000 * 60 * 60 * 24 * 90,
      minSweepIntervalMs: 5000,
    };
    const sharedSweepState = { lastSweepAt: 0 };

    const rotateSpyA = vi.fn().mockResolvedValue({ rotated: false });
    const { stop: stopA } = startScheduler(1000, { store: { rotateIfExpired: rotateSpyA } } as never, '/fake/heartbeat', retention, sharedSweepState);
    const rotateSpyB = vi.fn().mockResolvedValue({ rotated: false });
    const { stop: stopB } = startScheduler(1000, { store: { rotateIfExpired: rotateSpyB } } as never, '/fake/heartbeat', retention, sharedSweepState);

    // Both instances tick at t=1000: only ONE of them should actually sweep (whichever ticks
    // first), since they share the same throttle state -- proving the real sweep frequency
    // against the shared evidence log stays at minSweepIntervalMs, not halved by having 2 loops.
    await vi.advanceTimersByTimeAsync(1000);
    expect(rotateSpyA.mock.calls.length + rotateSpyB.mock.calls.length).toBe(1);

    stopA();
    stopB();
  });

  test('defaults minSweepIntervalMs to 0 (no throttle) when omitted, preserving existing per-tick sweep behavior', async () => {
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue({
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    });
    const rotateSpy = vi.fn().mockResolvedValue({ rotated: false });
    const fakeConfig = { store: { rotateIfExpired: rotateSpy } } as never;

    const { stop } = startScheduler(1000, fakeConfig, '/fake/heartbeat', {
      auditLogPath: path.join(os.tmpdir(), 'orbital-scheduler-retention-no-throttle-test.jsonl'),
      maxAgeMs: 1000 * 60 * 60 * 24 * 90, // no minSweepIntervalMs field
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(rotateSpy).toHaveBeenCalledTimes(3);
    stop();
  });
});

describe('startScheduler in-flight guard (review fix)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(heartbeatModule, 'touchHeartbeat').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const result = { runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [] };

  test('a tick that fires while the previous run is still in flight is skipped with a fixed log line', async () => {
    let finish: () => void = () => {};
    const spy = vi.spyOn(runModule, 'triggerRun').mockImplementation(() => new Promise((resolve) => { finish = () => resolve(result); }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { stop } = startScheduler(1000, { orbit: { kind: 'workloads' } } as never);
    await vi.advanceTimersByTimeAsync(3000);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
      '[orchestrator] workloads run still in progress; skipping this tick',
      '[orchestrator] workloads run still in progress; skipping this tick',
    ]);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(spy).toHaveBeenCalledTimes(2); // the next tick after completion runs again
    stop();
  });

  test('a run that rejects frees the guard', async () => {
    const spy = vi.spyOn(runModule, 'triggerRun').mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { stop } = startScheduler(1000, {} as never);
    await vi.advanceTimersByTimeAsync(3000);
    expect(spy).toHaveBeenCalledTimes(3);
    stop();
  });

  test('the heartbeat is still touched on a skipped tick', async () => {
    vi.spyOn(runModule, 'triggerRun').mockImplementation(() => new Promise(() => {}));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { stop } = startScheduler(1000, {} as never);
    await vi.advanceTimersByTimeAsync(3000);
    expect(heartbeatModule.touchHeartbeat).toHaveBeenCalledTimes(4);
    stop();
  });

  test('each orbit scheduler has its own guard', async () => {
    const spy = vi.spyOn(runModule, 'triggerRun').mockImplementation(() => new Promise(() => {}));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const a = startScheduler(1000, { orbit: { kind: 'workloads' } } as never);
    const b = startScheduler(1000, { orbit: { kind: 'network' } } as never);
    await vi.advanceTimersByTimeAsync(2000);
    expect(spy).toHaveBeenCalledTimes(2);
    a.stop();
    b.stop();
  });
});

describe('startScheduler: a run that never settles', () => {
  const RESULT = { runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [] };
  // 2 kinds x 1000 ms investigation timeout + maxRunMs 3000 + the 60 s margin
  const config = {
    orbit: { kind: 'workloads', investigationKinds: ['a', 'b'] }, investigationTimeoutMs: 1000,
    scope: { maxRunMs: 3000 }, heartbeat: vi.fn(),
  } as never;
  const DEADLINE = 3000 + 2 * 1000 + 60_000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(heartbeatModule, 'touchHeartbeat').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('the deadline is maxRunMs + kinds x investigation timeout + a margin; legacy has no maxRunMs', () => {
    expect(runDeadlineMs(config)).toBe(DEADLINE);
    expect(runDeadlineMs({ orbit: { investigationKinds: ['a'] }, investigationTimeoutMs: 120_000 } as never)).toBe(120_000 + 60_000);
  });

  test('a hung run is abandoned at the deadline: fixed log line, signal aborted, next tick starts a new run', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const signals: AbortSignal[] = [];
    const spy = vi.spyOn(runModule, 'triggerRun').mockImplementation((c) => {
      signals.push(c.signal!);
      return new Promise(() => undefined);
    });
    const { stop } = startScheduler(10_000, config);
    await vi.advanceTimersByTimeAsync(DEADLINE - 1);
    expect(spy).toHaveBeenCalledTimes(1); // still skipped as in progress
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000); // the run began at the first tick (10 s), so it is abandoned at 10 s + deadline
    expect(signals[0]!.aborted).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(signals[1]!.aborted).toBe(false);
    const lines = err.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain('[orchestrator] workloads run exceeded its deadline; abandoned it and released the schedule');
    stop();
  });

  test('while an abandoned run has not settled, neither the tick nor the run touches the heartbeat; settling restores it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const touch = heartbeatModule.touchHeartbeat as unknown as ReturnType<typeof vi.fn>;
    const inner = vi.fn();
    let settleFirst: (v: typeof RESULT) => void = () => undefined;
    let n = 0;
    vi.spyOn(runModule, 'triggerRun').mockImplementation((c) => {
      n++;
      c.heartbeat?.();
      if (n === 1) return new Promise((resolve) => { settleFirst = resolve; });
      return Promise.resolve(RESULT);
    });
    const { stop } = startScheduler(10_000, { ...(config as object), heartbeat: inner } as never, '/hb');
    await vi.advanceTimersByTimeAsync(DEADLINE - 1);
    const before = touch.mock.calls.length;
    expect(before).toBeGreaterThan(1);
    await vi.advanceTimersByTimeAsync(20_000); // deadline passes, run 2 starts and calls its heartbeat
    const atDeadline = touch.mock.calls.length;
    const innerAtDeadline = inner.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000); // six more ticks while run 1 is still hung
    expect(touch.mock.calls.length).toBe(atDeadline);
    expect(inner.mock.calls.length).toBe(innerAtDeadline);
    settleFirst(RESULT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(touch.mock.calls.length).toBeGreaterThan(atDeadline);
    stop();
  });

  test('a late result or failure of an abandoned run does not release the newer run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const settle: Array<(v: typeof RESULT) => void> = [];
    const spy = vi.spyOn(runModule, 'triggerRun').mockImplementation(() => new Promise((resolve) => { settle.push(resolve); }));
    const { stop } = startScheduler(10_000, config);
    await vi.advanceTimersByTimeAsync(DEADLINE + 20_000);
    expect(spy).toHaveBeenCalledTimes(2);
    settle[0]!(RESULT); // the abandoned run finishes late
    await vi.advanceTimersByTimeAsync(10_000);
    expect(spy).toHaveBeenCalledTimes(2); // run 2 is still in flight: this tick is skipped
    stop();
  });

  test('normal runs: triggerRun still receives every config field, one run per tick, no abandon line', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const spy = vi.spyOn(runModule, 'triggerRun').mockResolvedValue(RESULT);
    const { stop } = startScheduler(1000, { namespace: 'x', investigationTimeoutMs: 5 } as never);
    await vi.advanceTimersByTimeAsync(3000);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy.mock.calls[0]![0]).toMatchObject({ namespace: 'x', investigationTimeoutMs: 5 });
    expect(err).not.toHaveBeenCalled();
    stop();
  });
});

