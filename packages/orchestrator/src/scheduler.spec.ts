import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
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
});
