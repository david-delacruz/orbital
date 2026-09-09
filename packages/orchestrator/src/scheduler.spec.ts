import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as runModule from './run.js';
import * as heartbeatModule from './heartbeat.js';
import { startScheduler } from './scheduler.js';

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
});
