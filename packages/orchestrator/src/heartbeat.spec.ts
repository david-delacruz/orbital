import { describe, test, expect, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { touchHeartbeat } from './heartbeat.js';

describe('touchHeartbeat', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  test('creates the heartbeat file if it does not exist yet', () => {
    dir = mkdtempSync(join(tmpdir(), 'orbital-heartbeat-'));
    const path = join(dir, 'heartbeat');
    expect(existsSync(path)).toBe(false);

    touchHeartbeat(path);

    expect(existsSync(path)).toBe(true);
  });

  test('refreshes the mtime of an existing, stale heartbeat file', () => {
    dir = mkdtempSync(join(tmpdir(), 'orbital-heartbeat-'));
    const path = join(dir, 'heartbeat');
    touchHeartbeat(path);
    const staleTime = new Date(Date.now() - 10 * 60_000); // 10 minutes in the past
    utimesSync(path, staleTime, staleTime);
    expect(statSync(path).mtimeMs).toBeLessThan(Date.now() - 5 * 60_000);

    touchHeartbeat(path);

    expect(statSync(path).mtimeMs).toBeGreaterThan(staleTime.getTime());
    expect(statSync(path).mtimeMs).toBeGreaterThan(Date.now() - 5000);
  });
});
