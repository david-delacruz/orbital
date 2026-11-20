import { describe, test, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as runModule from './run.js';
import * as schedulerModule from './scheduler.js';
import { FeedbackStore } from './feedback/feedback-store.js';
import {
  runInitialAndSchedule, stopSchedulers, startOrbits, exitIfAllOrbitsFailed, createInternalAuditListener,
  buildScopeRunFields, reportApiServerAtStartup, startLoops, exitIfAllLoopsFailed, stopLoops,
} from './main.js';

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

  test('waits startDelayMs before the first run, with the heartbeat already touched', async () => {
    vi.useFakeTimers();
    try {
      heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-${Date.now()}-${Math.random()}`);
      const runSpy = vi.spyOn(runModule, 'triggerRun').mockResolvedValue(
        { runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [] },
      );
      vi.spyOn(schedulerModule, 'startScheduler').mockReturnValue({ stop: vi.fn() });

      const p = runInitialAndSchedule(60_000, {} as never, heartbeatPath, undefined, undefined, 5_000);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(fs.existsSync(heartbeatPath)).toBe(true);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(runSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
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
  test('supports four concurrent independent calls, each driving its own triggerRun()/startScheduler() invocation for its own RunConfig', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-concurrent-${Date.now()}-${Math.random()}`);

    const runResult: runModule.RunResult = {
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    };
    const triggerRunSpy = vi.spyOn(runModule, 'triggerRun').mockResolvedValue(runResult);
    const schedulerSpy = vi.spyOn(schedulerModule, 'startScheduler').mockReturnValue({ stop: vi.fn() });

    const workloadsRunConfig = { orbit: { kind: 'workloads' } } as unknown as runModule.RunConfig;
    const networkRunConfig = { orbit: { kind: 'network' } } as unknown as runModule.RunConfig;
    const identityRunConfig = { orbit: { kind: 'identity' } } as unknown as runModule.RunConfig;
    const postureRunConfig = { orbit: { kind: 'posture' } } as unknown as runModule.RunConfig;

    await Promise.all([
      runInitialAndSchedule(60_000, workloadsRunConfig, heartbeatPath),
      runInitialAndSchedule(60_000, networkRunConfig, heartbeatPath),
      runInitialAndSchedule(60_000, identityRunConfig, heartbeatPath),
      runInitialAndSchedule(60_000, postureRunConfig, heartbeatPath),
    ]);

    expect(triggerRunSpy).toHaveBeenCalledTimes(4);
    expect(triggerRunSpy).toHaveBeenCalledWith(workloadsRunConfig);
    expect(triggerRunSpy).toHaveBeenCalledWith(networkRunConfig);
    expect(triggerRunSpy).toHaveBeenCalledWith(identityRunConfig);
    expect(triggerRunSpy).toHaveBeenCalledWith(postureRunConfig);
    expect(schedulerSpy).toHaveBeenCalledTimes(4);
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
// REM-FIX MEDIUM (re-hunt after REM-FIX #1, commit 51d55cf): that fix switched main()'s two
// orbit-startup runInitialAndSchedule() calls from sequential await/await to Promise.all([...]).
// Promise.all() has no fail-isolation between the two calls -- if either genuinely rejects,
// Promise.all()'s fail-fast behavior propagates straight to main()'s own
// `.catch(() => process.exit(1))`, killing the ENTIRE process, including the OTHER orbit's
// scheduler loop that may have already started successfully and is running fine. Currently
// unreachable (touchHeartbeat() never throws, triggerRun() has an inline .catch()), but this was
// an untested, unenforced invariant. startOrbits() is extracted as its own exported function
// (main()'s own body stays untestable in isolation, per this file's existing header caveat) so
// this fail-isolation property has a direct unit test.
// ---------------------------------------------------------------------------
describe('startOrbits', () => {
  let heartbeatPath: string;

  afterEach(() => {
    fs.rmSync(heartbeatPath, { force: true });
    vi.restoreAllMocks();
  });

  test('isolates failure between four runInitialAndSchedule() calls: a rejecting posture-orbit call does not tear down the other three already-started orbits\' schedulers, and does not kill the process', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-startorbits-${Date.now()}-${Math.random()}`);

    const runResult: runModule.RunResult = {
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    };
    const healthyWorkloadsHandle = { stop: vi.fn() };
    const healthyNetworkHandle = { stop: vi.fn() };
    const healthyIdentityHandle = { stop: vi.fn() };
    const triggerRunSpy = vi.spyOn(runModule, 'triggerRun').mockResolvedValue(runResult);
    const schedulerSpy = vi.spyOn(schedulerModule, 'startScheduler')
      .mockReturnValueOnce(healthyWorkloadsHandle)
      .mockReturnValueOnce(healthyNetworkHandle)
      .mockReturnValueOnce(healthyIdentityHandle)
      .mockImplementationOnce(() => { throw new Error('posture scheduler boom'); });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const processExitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit should not have been called');
    });

    const workloadsPromise = runInitialAndSchedule(60_000, {} as never, heartbeatPath);
    const networkPromise = runInitialAndSchedule(60_000, {} as never, heartbeatPath);
    const identityPromise = runInitialAndSchedule(60_000, {} as never, heartbeatPath);
    const posturePromise = runInitialAndSchedule(60_000, {} as never, heartbeatPath);

    const result = await startOrbits(workloadsPromise, networkPromise, identityPromise, posturePromise);

    // All four orbits' startup was actually attempted (triggerRun/startScheduler each invoked
    // four times).
    expect(triggerRunSpy).toHaveBeenCalledTimes(4);
    expect(schedulerSpy).toHaveBeenCalledTimes(4);

    // The three healthy orbits' handles are returned and were NOT torn down as a side effect of
    // the fourth orbit's rejection.
    expect(result.workloadsHandle).toBe(healthyWorkloadsHandle);
    expect(healthyWorkloadsHandle.stop).not.toHaveBeenCalled();
    expect(result.networkHandle).toBe(healthyNetworkHandle);
    expect(healthyNetworkHandle.stop).not.toHaveBeenCalled();
    expect(result.identityHandle).toBe(healthyIdentityHandle);
    expect(healthyIdentityHandle.stop).not.toHaveBeenCalled();

    // The failed orbit's handle is absent, and its failure was logged, naming which orbit failed.
    expect(result.postureHandle).toBeUndefined();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('posture'),
      expect.any(Error),
    );

    // Fail-fast behavior did not propagate to process.exit().
    expect(processExitSpy).not.toHaveBeenCalled();
  });

  test('returns all four handles when none reject', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-startorbits-ok-${Date.now()}-${Math.random()}`);

    const runResult: runModule.RunResult = {
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    };
    const workloadsHandle = { stop: vi.fn() };
    const networkHandle = { stop: vi.fn() };
    const identityHandle = { stop: vi.fn() };
    const postureHandle = { stop: vi.fn() };
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue(runResult);
    vi.spyOn(schedulerModule, 'startScheduler')
      .mockReturnValueOnce(workloadsHandle)
      .mockReturnValueOnce(networkHandle)
      .mockReturnValueOnce(identityHandle)
      .mockReturnValueOnce(postureHandle);

    const result = await startOrbits(
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
    );

    expect(result.workloadsHandle).toBe(workloadsHandle);
    expect(result.networkHandle).toBe(networkHandle);
    expect(result.identityHandle).toBe(identityHandle);
    expect(result.postureHandle).toBe(postureHandle);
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

  test('still calls the second, third, AND fourth handles\' stop() even when the first handle\'s stop() throws', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const throwingStop = vi.fn(() => { throw new Error('boom'); });
    const secondStop = vi.fn();
    const thirdStop = vi.fn();
    const fourthStop = vi.fn();

    stopSchedulers({ stop: throwingStop }, { stop: secondStop }, { stop: thirdStop }, { stop: fourthStop });

    expect(throwingStop).toHaveBeenCalledTimes(1);
    expect(secondStop).toHaveBeenCalledTimes(1);
    expect(thirdStop).toHaveBeenCalledTimes(1);
    expect(fourthStop).toHaveBeenCalledTimes(1);
    expect(consoleSpy).toHaveBeenCalled();
  });

  test('calls all four stop() functions normally when none throw', () => {
    const firstStop = vi.fn();
    const secondStop = vi.fn();
    const thirdStop = vi.fn();
    const fourthStop = vi.fn();

    stopSchedulers({ stop: firstStop }, { stop: secondStop }, { stop: thirdStop }, { stop: fourthStop });

    expect(firstStop).toHaveBeenCalledTimes(1);
    expect(secondStop).toHaveBeenCalledTimes(1);
    expect(thirdStop).toHaveBeenCalledTimes(1);
    expect(fourthStop).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Phase 4 (apply-recommendations-with-human-approval plan): `remediation-executor` runs as a
// separate Pod and cannot share the orchestrator's local `emptyDir` evidence log, so it calls
// back into this narrow, additive internal HTTP listener to append every approval-lifecycle
// event to the SAME hash-chained log the scheduler loop already writes to (the one,
// already-constructed JsonlAuditStore instance -- `store` is already in scope in main()).
// Defense-in-depth: even though the only real caller is a narrowly-RBAC'd,
// NetworkPolicy-restricted pod, this validates `body.tool` starts with `remediation.` before
// ever calling the shared store's append().
// ---------------------------------------------------------------------------
describe('createInternalAuditListener', () => {
  let servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    servers = [];
  });

  async function startListener(store: { append: ReturnType<typeof vi.fn> }): Promise<string> {
    const server = createInternalAuditListener(store as never);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as AddressInfo).port;
    return `http://localhost:${port}`;
  }

  test('rejects a non-remediation.* tool with 400 and never calls store.append()', async () => {
    const append = vi.fn();
    const baseUrl = await startListener({ append });

    const res = await fetch(`${baseUrl}/internal/audit-events`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool: 'list_pods', timestamp: 't', actor: 'a', args: {}, decision: 'log' }),
    });

    expect(res.status).toBe(400);
    expect(append).not.toHaveBeenCalled();
  });

  test('accepts a remediation.* tool, calls the shared store.append() with the exact body, and returns the appended entry', async () => {
    const appendedEntry = { seq: 1, hash: 'h', prevHash: 'p', timestamp: 't', actor: 'a', tool: 'remediation.requested', args: {}, decision: 'require_approval' };
    const append = vi.fn().mockResolvedValue(appendedEntry);
    const baseUrl = await startListener({ append });
    const inputBody = { tool: 'remediation.requested', timestamp: 't', actor: 'a', args: {}, decision: 'require_approval' };

    const res = await fetch(`${baseUrl}/internal/audit-events`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(inputBody),
    });

    expect(res.status).toBe(200);
    expect(append).toHaveBeenCalledWith(inputBody);
    const body = await res.json();
    expect(body).toEqual(appendedEntry);
  });

  test('acceptAuditEvents:false refuses POST /internal/audit-events with 404 not_found and never appends', async () => {
    const append = vi.fn();
    const server = createInternalAuditListener({ append } as never, undefined, { acceptAuditEvents: false });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;

    const res = await fetch(`${baseUrl}/internal/audit-events`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool: 'remediation.requested', timestamp: 't', actor: 'a', args: {}, decision: 'require_approval' }),
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(append).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// REM-FIX CRITICAL (3rd re-hunt after 2 prior REM-FIXes, correlated both-orbits-fail blind
// spot): startOrbits() correctly isolates failure between the two orbit loops -- a single
// rejecting call never tears down the other, already-started orbit (see the 'startOrbits'
// describe block above). But both main()'s runInitialAndSchedule() calls share the SAME
// default heartbeatPath, so a single underlying cause (e.g. a shared-path filesystem failure)
// is a plausible correlated cause that can make BOTH calls reject simultaneously. When that
// happens, startOrbits() returns { workloadsHandle: undefined, networkHandle: undefined } --
// without this check, main() would log two error lines and then proceed to register signal
// handlers and return normally, leaving the process alive (the Prometheus /metrics listener
// keeps the event loop open) with ZERO schedulers running and no immediate crash signal.
// exitIfBothOrbitsFailed() gives the container orchestrator an unambiguous, immediate restart
// signal instead of waiting on heartbeat staleness + the K8s liveness probe. It intentionally
// leaves the "one succeeds, one fails" case untouched -- a partial start keeps running.
// ---------------------------------------------------------------------------
describe('exitIfAllOrbitsFailed', () => {
  let heartbeatPath: string;

  afterEach(() => {
    fs.rmSync(heartbeatPath, { force: true });
    vi.restoreAllMocks();
  });

  test('calls process.exit(1) when all four orbit-startup calls reject (correlated failure)', async () => {
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-allfail-${Date.now()}-${Math.random()}`);

    const runResult: runModule.RunResult = {
      runId: 'r', delivered: [], inconclusive: [], totalCostUsd: 0, prometheusPort: 0, deliveryFailures: [],
    };
    vi.spyOn(runModule, 'triggerRun').mockResolvedValue(runResult);
    // All four orbit-startup calls' startScheduler() throws -- simulating the correlated,
    // shared-cause failure described above (each runInitialAndSchedule() call rejects
    // independently, but from the same underlying root cause).
    vi.spyOn(schedulerModule, 'startScheduler').mockImplementation(() => {
      throw new Error('shared heartbeat path filesystem failure');
    });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const processExitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    const { workloadsHandle, networkHandle, identityHandle, postureHandle } = await startOrbits(
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
      runInitialAndSchedule(60_000, {} as never, heartbeatPath),
    );

    exitIfAllOrbitsFailed(workloadsHandle, networkHandle, identityHandle, postureHandle);

    expect(processExitSpy).toHaveBeenCalledTimes(1);
    expect(processExitSpy).toHaveBeenCalledWith(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('all'));
  });

  test('does NOT call process.exit() when only one of four orbits fails (partial start keeps running, unchanged)', () => {
    const processExitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-allfail-partial-${Date.now()}-${Math.random()}`);
    fs.writeFileSync(heartbeatPath, '');
    const healthyHandle = { stop: vi.fn() };

    exitIfAllOrbitsFailed(healthyHandle, healthyHandle, healthyHandle, undefined);
    exitIfAllOrbitsFailed(healthyHandle, healthyHandle, undefined, healthyHandle);
    exitIfAllOrbitsFailed(healthyHandle, undefined, healthyHandle, healthyHandle);
    exitIfAllOrbitsFailed(undefined, healthyHandle, healthyHandle, healthyHandle);

    expect(processExitSpy).not.toHaveBeenCalled();
  });

  test('does NOT call process.exit() when only two of four orbits fail (2-of-4 partial failure)', () => {
    const processExitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-allfail-2of4-${Date.now()}-${Math.random()}`);
    fs.writeFileSync(heartbeatPath, '');
    const healthyHandle = { stop: vi.fn() };

    exitIfAllOrbitsFailed(healthyHandle, healthyHandle, undefined, undefined);
    exitIfAllOrbitsFailed(healthyHandle, undefined, healthyHandle, undefined);
    exitIfAllOrbitsFailed(undefined, undefined, healthyHandle, healthyHandle);

    expect(processExitSpy).not.toHaveBeenCalled();
  });

  test('does NOT call process.exit() when three of four orbits fail (3-of-4 partial failure, new territory the 3-orbit version could not express)', () => {
    const processExitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-allfail-3of4-${Date.now()}-${Math.random()}`);
    fs.writeFileSync(heartbeatPath, '');
    const healthyHandle = { stop: vi.fn() };

    exitIfAllOrbitsFailed(healthyHandle, undefined, undefined, undefined);
    exitIfAllOrbitsFailed(undefined, healthyHandle, undefined, undefined);
    exitIfAllOrbitsFailed(undefined, undefined, healthyHandle, undefined);
    exitIfAllOrbitsFailed(undefined, undefined, undefined, healthyHandle);

    expect(processExitSpy).not.toHaveBeenCalled();
  });

  test('does NOT call process.exit() when all four orbits start successfully', () => {
    const processExitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    heartbeatPath = path.join(os.tmpdir(), `orbital-main-heartbeat-test-allfail-ok-${Date.now()}-${Math.random()}`);
    fs.writeFileSync(heartbeatPath, '');

    exitIfAllOrbitsFailed({ stop: vi.fn() }, { stop: vi.fn() }, { stop: vi.fn() }, { stop: vi.fn() });

    expect(processExitSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The scan endpoints share the internal listener (same pod, reached by the server container over
// localhost). They only ever start a scan through ScanService, which owns the cost guards.
// ---------------------------------------------------------------------------
describe('createInternalAuditListener scan routes', () => {
  let servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    servers = [];
  });

  async function start(scan?: { status: () => unknown; request: (o?: string[]) => unknown }): Promise<string> {
    const server = createInternalAuditListener({ append: vi.fn() } as never, scan as never);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    return `http://localhost:${(server.address() as AddressInfo).port}`;
  }

  const post = (base: string, body: unknown) =>
    fetch(`${base}/internal/scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('GET returns the scan status', async () => {
    const base = await start({ status: () => ({ running: true, orbits: ['network'], startedAt: 't', finishedAt: null }), request: vi.fn() });
    const res = await fetch(`${base}/internal/scan`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ running: true });
  });

  test('POST starts a scan and answers 202 with the orbits', async () => {
    const request = vi.fn(() => ({ accepted: true, orbits: ['network'] }));
    const base = await start({ status: vi.fn(), request });
    const res = await post(base, { orbits: ['network'] });
    expect(res.status).toBe(202);
    expect(request).toHaveBeenCalledWith(['network']);
  });

  test.each([
    ['busy', 409],
    ['cooldown', 429],
    ['daily-cap', 429],
    ['unknown-orbit', 400],
  ])('maps a refusal for %s to HTTP %i', async (reason, status) => {
    const base = await start({ status: vi.fn(), request: () => ({ accepted: false, reason, message: 'm' }) });
    const res = await post(base, {});
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ reason });
  });

  test('rejects a malformed orbits list before it reaches the scan service', async () => {
    const request = vi.fn();
    const base = await start({ status: vi.fn(), request });
    expect((await post(base, { orbits: 'network' })).status).toBe(400);
    expect((await post(base, { orbits: [1, 2] })).status).toBe(400);
    expect((await post(base, { orbits: Array(50).fill('network') })).status).toBe(400);
    expect(request).not.toHaveBeenCalled();
  });

  test('without a scan service the route does not exist', async () => {
    const base = await start(undefined);
    expect((await fetch(`${base}/internal/scan`)).status).toBe(404);
  });
});

describe('buildScopeRunFields (ADR 0011)', () => {
  afterEach(() => vi.unstubAllEnvs());
  const deps = () => {
    const lister = vi.fn(async () => [{ name: 'team-a' }, { name: 'kube-system' }, { name: 'orbital' }]);
    const rotation = { order: vi.fn((_o: string, ns: string[]) => ns), markVisited: vi.fn() };
    return {
      lister, rotation,
      createLister: vi.fn((_selector?: string) => lister),
      createRotation: vi.fn((_path: string) => rotation),
    };
  };
  const setEnv = (env: Record<string, string>) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  };

  test('legacy env: no scope, the namespace and the per-run cap pass through unchanged', () => {
    setEnv({ ORBITAL_WATCH_NAMESPACE: 'apps', ORBITAL_MAX_USD_PER_RUN: '5', ORBITAL_MAX_USD_PER_DAY: '5' });
    const d = deps();
    const f = buildScopeRunFields(process.env, d);
    expect(f.scope).toBeUndefined();
    expect(f.namespace).toBe('apps');
    expect(f.maxUsdPerRun).toBe(5);
    expect(d.createLister).not.toHaveBeenCalled();
    expect(d.createRotation).not.toHaveBeenCalled();
  });

  test('multi mode: the per-run wall-clock budget defaults to 80% of the schedule interval (at least 60 s) and can be set or disabled', () => {
    const budget = (env: Record<string, string>) => {
      vi.unstubAllEnvs();
      setEnv({ ORBITAL_WATCH_MODE: 'all', ...env });
      return buildScopeRunFields(process.env, deps()).scope!.maxRunMs;
    };
    expect(budget({})).toBe(60_000); // default interval 60 s: 80% = 48 s, floored to 60 s
    expect(budget({ ORBITAL_SCHEDULE_INTERVAL_MS: '900000' })).toBe(720_000);
    expect(budget({ ORBITAL_SCHEDULE_INTERVAL_MS: '900000', ORBITAL_MAX_RUN_SECONDS: '30' })).toBe(30_000);
    expect(budget({ ORBITAL_MAX_RUN_SECONDS: '0' })).toBe(0);
  });

  test.each(['', ' ', '\t'])('a blank numeric env %j is unset, not 0 (which would mean unlimited namespaces)', (blank) => {
    setEnv({ ORBITAL_WATCH_MODE: 'all', ORBITAL_MAX_NAMESPACES_PER_RUN: blank, ORBITAL_MAX_USD_PER_DAY: blank, ORBITAL_MAX_RUN_SECONDS: blank });
    const f = buildScopeRunFields(process.env, deps());
    expect(f.scope!.maxNamespacesPerRun).toBe(10);
    expect(f.scope!.maxRunMs).toBe(60_000);
  });

  test('all mode: clamps the per-run cap to the daily share, defaults K to 10, resolves live namespaces through the scope', async () => {
    setEnv({
      ORBITAL_WATCH_MODE: 'all', ORBITAL_WATCH_EXCLUDE: 'kube-system,orbital',
      ORBITAL_MAX_USD_PER_RUN: '5', ORBITAL_MAX_USD_PER_DAY: '5',
    });
    const d = deps();
    const f = buildScopeRunFields(process.env, d);
    expect(f.maxUsdPerRun).toBe(0.3125);
    expect(f.scope).toBeDefined();
    expect(f.scope!.mode).toBe('all');
    expect(f.scope!.maxNamespacesPerRun).toBe(10);
    expect(await f.scope!.resolve()).toEqual(['team-a']);
    expect(d.createLister).toHaveBeenCalledWith(undefined);
    expect(d.createRotation).toHaveBeenCalledWith('/data/scope-rotation.json');
  });

  test('selector mode passes the selector to the lister; K, the min-ticks divisor and the state path come from env', () => {
    setEnv({
      ORBITAL_WATCH_MODE: 'selector', ORBITAL_WATCH_SELECTOR: 'team=x',
      ORBITAL_MAX_NAMESPACES_PER_RUN: '3', ORBITAL_DAILY_CAP_MIN_TICKS: '8',
      ORBITAL_MAX_USD_PER_RUN: '5', ORBITAL_MAX_USD_PER_DAY: '16',
      ORBITAL_SCOPE_ROTATION_STATE_PATH: '/tmp/rot.json',
    });
    const d = deps();
    const f = buildScopeRunFields(process.env, d);
    expect(d.createLister).toHaveBeenCalledWith('team=x');
    expect(d.createRotation).toHaveBeenCalledWith('/tmp/rot.json');
    expect(f.scope).toMatchObject({ mode: 'selector', maxNamespacesPerRun: 3 });
    expect(f.maxUsdPerRun).toBe(0.5);
  });

  test('list mode resolves to exactly the listed namespaces without listing the cluster', async () => {
    setEnv({ ORBITAL_WATCH_MODE: 'list', ORBITAL_WATCH_NAMESPACES: 'b,a' });
    const d = deps();
    const f = buildScopeRunFields(process.env, d);
    expect(await f.scope!.resolve()).toEqual(['a', 'b']);
    expect(d.lister).not.toHaveBeenCalled();
    expect(f.maxUsdPerRun).toBeUndefined();
  });

  test('without any scope variable it throws a clear error', () => {
    expect(() => buildScopeRunFields({}, deps())).toThrow(/no watch scope configured/);
  });
});

describe('reportApiServerAtStartup (ADR 0012 D3)', () => {
  afterEach(() => vi.restoreAllMocks());
  const status = (state: string, hint: string | null) => ({ state, checkedAt: null, hint }) as never;

  test('an unreachable API logs one ERROR line that starts with the fixed phrase and carries the hint', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await reportApiServerAtStartup(async () => status('unreachable', 'HINT network.apiServer.cidrs'));
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]![0]).toBe('[orchestrator] ERROR: Kubernetes API server unreachable: HINT network.apiServer.cidrs');
  });

  test.each(['ok', 'not-in-cluster', 'pending'])('state %s logs nothing', async (state) => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await reportApiServerAtStartup(async () => status(state, null));
    expect(err).not.toHaveBeenCalled();
  });

  test('a failing check never throws out of the startup path', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(reportApiServerAtStartup(async () => { throw new Error('boom'); })).resolves.toBeUndefined();
    expect(err).not.toHaveBeenCalled();
  });
});

describe('startLoops / exitIfAllLoopsFailed / stopLoops (any number of orbit loops, ADR 0013)', () => {
  afterEach(() => vi.restoreAllMocks());
  const handle = (stop: () => void = vi.fn()) => ({ stop }) as never;

  test('startLoops returns the handles in order, logs each rejection by label and never rejects', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h1 = handle();
    const h3 = handle();
    const out = await startLoops([
      { label: 'workloads', promise: Promise.resolve(h1) },
      { label: 'network@remote-b', promise: Promise.reject(new Error('boom')) },
      { label: 'identity', promise: Promise.resolve(h3) },
    ]);
    expect(out).toEqual([h1, undefined, h3]);
    expect(err).toHaveBeenCalledWith('[orchestrator] network@remote-b failed to start:', expect.any(Error));
  });

  test('exitIfAllLoopsFailed exits only when every loop failed', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    exitIfAllLoopsFailed([undefined, handle()]);
    expect(exit).not.toHaveBeenCalled();
    exitIfAllLoopsFailed([undefined, undefined]);
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('stopLoops stops every handle even when one throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = vi.fn();
    const c = vi.fn();
    stopLoops([handle(a), handle(() => { throw new Error('x'); }), undefined, handle(c)]);
    expect(a).toHaveBeenCalledTimes(1);
    expect(c).toHaveBeenCalledTimes(1);
  });
});

describe('createInternalAuditListener cluster routes (ADR 0013)', () => {
  let servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    servers = [];
  });
  const health = { id: 'remote-b', state: 'reachable' };

  async function start(opts: Parameters<typeof createInternalAuditListener>[2], scan?: unknown): Promise<string> {
    const server = createInternalAuditListener({ append: vi.fn() } as never, scan as never, opts);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    return `http://localhost:${(server.address() as AddressInfo).port}`;
  }

  test('GET /internal/clusters returns the remote cluster health array', async () => {
    const base = await start({ clusters: () => [health as never] });
    const res = await fetch(`${base}/internal/clusters`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([health]);
  });

  test('without a cluster source the route does not exist (404, unchanged behaviour)', async () => {
    const base = await start({});
    expect((await fetch(`${base}/internal/clusters`)).status).toBe(404);
  });

  test('a non-GET is refused with 405', async () => {
    const base = await start({ clusters: () => [] });
    expect((await fetch(`${base}/internal/clusters`, { method: 'POST' })).status).toBe(405);
  });

  test('POST /internal/scan forwards a valid cluster and refuses an invalid one before the scan service', async () => {
    const request = vi.fn(() => ({ accepted: true, orbits: ['workloads'], cluster: 'remote-b' }));
    const base = await start({}, { status: vi.fn(), request });
    const post = (body: unknown) => fetch(`${base}/internal/scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await post({ orbits: ['workloads'], cluster: 'remote-b' })).status).toBe(202);
    expect(request).toHaveBeenCalledWith(['workloads'], 'remote-b');
    request.mockClear();
    for (const bad of ['Bad Name', 5, '', 'x'.repeat(40)]) {
      const res = await post({ cluster: bad });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_cluster' });
    }
    expect(request).not.toHaveBeenCalled();
  });

  test('an unknown-cluster refusal maps to 400', async () => {
    const base = await start({}, { status: vi.fn(), request: () => ({ accepted: false, reason: 'unknown-cluster', message: 'm' }) });
    const res = await fetch(`${base}/internal/scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cluster: 'nope' }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason: 'unknown-cluster' });
  });
});

describe('createInternalAuditListener: /internal/feedback (ADR 0019)', () => {
  let servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    servers = [];
  });

  async function start(feedback?: FeedbackStore): Promise<string> {
    const server = createInternalAuditListener({ append: vi.fn() } as never, undefined, feedback ? { feedback } : {});
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    return `http://localhost:${(server.address() as AddressInfo).port}`;
  }
  const post = (url: string, body: unknown) =>
    fetch(`${url}/internal/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('stores a valid rating and lists it', async () => {
    const store = new FeedbackStore({ now: () => new Date('2026-11-20T10:00:00.000Z') });
    const url = await start(store);
    const res = await post(url, { verdictId: 'VRD-1', rating: 'wrong', note: 'that pod is a batch job' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdictId: 'VRD-1', rating: 'wrong', note: 'that pod is a batch job', at: '2026-11-20T10:00:00.000Z' });
    const list = (await (await fetch(`${url}/internal/feedback`)).json()) as { latest: unknown[]; all: unknown[] };
    expect(list.latest).toHaveLength(1);
    expect(list.all).toHaveLength(1);
  });

  test('refuses an invalid body with 400 and stores nothing', async () => {
    const store = new FeedbackStore();
    const url = await start(store);
    for (const body of [{ verdictId: 'VRD-1', rating: 'meh' }, { verdictId: 'VRD-1', rating: 'useful', extra: true }, { rating: 'useful' }]) {
      expect((await post(url, body)).status).toBe(400);
    }
    const bad = await fetch(`${url}/internal/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
    expect(bad.status).toBe(400);
    expect(store.readAll()).toEqual([]);
    expect((await fetch(`${url}/internal/feedback`, { method: 'DELETE' })).status).toBe(405);
  });

  test('without a feedback store the route does not exist', async () => {
    const url = await start();
    expect((await post(url, { verdictId: 'VRD-1', rating: 'useful' })).status).toBe(404);
  });
});
