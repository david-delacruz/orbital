import { describe, test, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as runModule from './run.js';
import * as schedulerModule from './scheduler.js';
import { runInitialAndSchedule, stopSchedulers } from './main.js';

// ---------------------------------------------------------------------------
// REM-FIX CRITICAL (regression from 44fcdb5's readinessProbe fix): the heartbeat file was
// previously only first touched inside startScheduler(), which main.ts calls ONLY AFTER
// `await triggerRun(runConfig)` (the initial, unscheduled run) resolves. A first run slower
// than the readinessProbe's initialDelaySeconds+failureThreshold*periodSeconds window
// (realistic on a large cluster) left the heartbeat file missing, failing BOTH containers'
// pod-level Ready state -- server (UI/API) included, since Kubernetes ANDs container
// readiness across the whole Pod.
// ---------------------------------------------------------------------------
describe('runInitialAndSchedule', () => {
  let heartbeatPath: string;

  afterEach(() => {
    fs.rmSync(heartbeatPath, { force: true });
    vi.restoreAllMocks();
  });

  test('touches the heartbeat file BEFORE awaiting a slow initial triggerRun(), keeping it fresh while that run is still in flight', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-${Date.now()}-${Math.random()}`);

    let resolveRun!: () => void;
    const slowRun = new Promise<runModule.RunResult>((resolve) => {
      resolveRun = () =>
        resolve({ runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [] });
    });
    vi.spyOn(runModule, 'triggerRun').mockReturnValue(slowRun);
    const schedulerSpy = vi.spyOn(schedulerModule, 'startScheduler').mockReturnValue({ stop: vi.fn() });

    const runPromise = runInitialAndSchedule(60_000, {} as never, heartbeatPath);

    // Let the microtask queue flush so the synchronous touchHeartbeat() call (which happens
    // before the `await triggerRun(...)` line) has actually run, while the slow triggerRun()
    // is still unresolved.
    await Promise.resolve();
    await Promise.resolve();

    expect(fs.existsSync(heartbeatPath)).toBe(true);
    const mtimeMs = fs.statSync(heartbeatPath).mtimeMs;
    expect(Date.now() - mtimeMs).toBeLessThan(3 * 60_000);

    // startScheduler() must NOT have started yet -- confirms the original P4.5 "don't
    // double-run on a too-short interval" ordering is unchanged by this fix: touching the
    // heartbeat happens BEFORE triggerRun(), but startScheduler() still only starts AFTER
    // the initial triggerRun() settles.
    expect(schedulerSpy).not.toHaveBeenCalled();

    resolveRun();
    await runPromise;

    expect(schedulerSpy).toHaveBeenCalledTimes(1);
  });

  test('starts the scheduler after a rejected initial triggerRun(), having already touched the heartbeat', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-${Date.now()}-${Math.random()}`);
    vi.spyOn(runModule, 'triggerRun').mockRejectedValue(new Error('boom'));
    const schedulerSpy = vi.spyOn(schedulerModule, 'startScheduler').mockReturnValue({ stop: vi.fn() });
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await runInitialAndSchedule(60_000, {} as never, heartbeatPath);

    expect(fs.existsSync(heartbeatPath)).toBe(true);
    expect(consoleSpy).toHaveBeenCalled();
    expect(schedulerSpy).toHaveBeenCalledTimes(1);
  });

  // ---------------------------------------------------------------------------
  // Phase 3 (network orbit fan-out wiring): main()'s own body constructs TWO RunConfigs
  // (one per orbit) and calls runInitialAndSchedule() twice via Promise.all() (REM-FIX HIGH
  // finding 3: main() now genuinely runs the two orbits' initial runs concurrently, not just
  // sequentially -- confirmed safe since BudgetGate is constructed fresh per triggerRun() call
  // and the shared JsonlAuditStore serializes its own appends internally), sharing the same
  // heartbeatPath (safe -- touchHeartbeat() only updates the file's mtime; the liveness/readiness
  // probes only check "was it touched recently", not "by which loop", see main.ts's own
  // Promise.all() call site) and the same sweepState object (REM-FIX HIGH finding 1). main()'s
  // own two-RunConfig-building/wiring logic stays untestable in isolation (real env
  // vars/clients, per this file's existing header caveat) -- proven instead by Phase 5's
  // live-cluster exit gate. This test proves the actual testable primitive Phase 3 (and now
  // main()'s real Promise.all() usage) relies on: that runInitialAndSchedule() supports being
  // invoked twice, concurrently, in the same process, with two distinct RunConfigs, and each
  // call independently drives its own triggerRun()/startScheduler() invocation.
  // ---------------------------------------------------------------------------
  test('supports two concurrent independent calls, each driving its own triggerRun()/startScheduler() invocation for its own RunConfig', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-concurrent-${Date.now()}-${Math.random()}`);

    const runResult: runModule.RunResult = {
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    };
    const triggerRunSpy = vi.spyOn(runModule, 'triggerRun').mockResolvedValue(runResult);
    const schedulerSpy = vi.spyOn(schedulerModule, 'startScheduler').mockReturnValue({ stop: vi.fn() });

    const workloadsRunConfig = { orbit: { kind: 'workloads' } } as unknown as runModule.RunConfig;
    const networkRunConfig = { orbit: { kind: 'network' } } as unknown as runModule.RunConfig;

    await Promise.all([
      runInitialAndSchedule(60_000, workloadsRunConfig, heartbeatPath),
      runInitialAndSchedule(60_000, networkRunConfig, heartbeatPath),
    ]);

    expect(triggerRunSpy).toHaveBeenCalledTimes(2);
    expect(triggerRunSpy).toHaveBeenCalledWith(workloadsRunConfig);
    expect(triggerRunSpy).toHaveBeenCalledWith(networkRunConfig);
    expect(schedulerSpy).toHaveBeenCalledTimes(2);
  });

  // ---------------------------------------------------------------------------
  // REM-FIX HIGH (network-orbit REM-FIX finding 1): runInitialAndSchedule() forwards an optional
  // externally-owned sweepState object straight through to startScheduler(), so main.ts can share
  // ONE sweepState between its two orbit loops (see main.ts's two runInitialAndSchedule() call
  // sites) instead of each loop throttling its retention sweep independently against the shared
  // evidence log.
  // ---------------------------------------------------------------------------
  test('forwards an externally-owned sweepState object through to startScheduler()', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-sweepstate-${Date.now()}-${Math.random()}`);
    const runResult: runModule.RunResult = {
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    };
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue(runResult);
    const schedulerSpy = vi.spyOn(schedulerModule, 'startScheduler').mockReturnValue({ stop: vi.fn() });
    const sharedSweepState = { lastSweepAt: 0 };

    await runInitialAndSchedule(60_000, {} as never, heartbeatPath, undefined, sharedSweepState);

    expect(schedulerSpy).toHaveBeenCalledWith(60_000, {}, heartbeatPath, undefined, sharedSweepState);
  });
});

// ---------------------------------------------------------------------------
// REM-FIX MEDIUM (network-orbit REM-FIX finding 4): shutdown() previously called
// workloadsHandle.stop() then networkHandle.stop() with no isolation -- benign today (stop() is
// just clearInterval(), cannot throw), but latent: if stop() is ever extended to do something
// that can throw, a throw from the first .stop() would silently prevent the second orbit's loop
// from actually stopping. stopSchedulers() isolates the two calls so one throwing can never
// prevent the other from being invoked.
// ---------------------------------------------------------------------------
describe('stopSchedulers', () => {
  afterEach(() => vi.restoreAllMocks());

  test('still calls the second handle\'s stop() even when the first handle\'s stop() throws', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const throwingStop = vi.fn(() => { throw new Error('boom'); });
    const secondStop = vi.fn();

    stopSchedulers({ stop: throwingStop }, { stop: secondStop });

    expect(throwingStop).toHaveBeenCalledTimes(1);
    expect(secondStop).toHaveBeenCalledTimes(1);
    expect(consoleSpy).toHaveBeenCalled();
  });

  test('calls both stop() functions normally when neither throws', () => {
    const firstStop = vi.fn();
    const secondStop = vi.fn();

    stopSchedulers({ stop: firstStop }, { stop: secondStop });

    expect(firstStop).toHaveBeenCalledTimes(1);
    expect(secondStop).toHaveBeenCalledTimes(1);
  });
});
