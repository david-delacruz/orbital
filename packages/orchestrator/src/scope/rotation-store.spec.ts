import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { RotationStore } from './rotation-store.js';

describe('RotationStore', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
    vi.restoreAllMocks();
  });
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rotation-'));
    dirs.push(d);
    return path.join(d, 'scope-rotation.json');
  };

  test('orders never-visited first, then least recently visited, per orbit', () => {
    let t = 1000;
    const store = new RotationStore({ statePath: tmp(), now: () => t });
    store.markVisited('workloads', 'b');
    t = 2000;
    store.markVisited('workloads', 'a');
    store.markVisited('network', 'c');
    expect(store.order('workloads', ['a', 'b', 'c'])).toEqual(['c', 'b', 'a']);
    expect(store.order('network', ['a', 'c'])).toEqual(['a', 'c']);
  });

  test('visits within one millisecond keep their order', () => {
    const store = new RotationStore({ statePath: tmp(), now: () => 5 });
    store.markVisited('w', 'z');
    store.markVisited('w', 'a');
    expect(store.order('w', ['a', 'z'])).toEqual(['z', 'a']);
  });

  test('persists {version:1, entries} via tmp and rename, and a new store reads it back', () => {
    const file = tmp();
    const store = new RotationStore({ statePath: file, now: () => 42 });
    store.markVisited('workloads', 'team-a');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ version: 1, entries: { 'workloads/team-a': 42 } });
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    const again = new RotationStore({ statePath: file, now: () => 100 });
    expect(again.order('workloads', ['team-a', 'team-b'])).toEqual(['team-b', 'team-a']);
  });

  test('a corrupt or foreign-shaped file loads as empty', () => {
    const file = tmp();
    fs.writeFileSync(file, '{not json');
    expect(new RotationStore({ statePath: file }).order('w', ['b', 'a'])).toEqual(['a', 'b']);
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { 'w/a': 'x', 'w/b': 3 } }));
    expect(new RotationStore({ statePath: file }).order('w', ['a', 'b'])).toEqual(['a', 'b']);
    expect(new RotationStore({ statePath: file }).order('w', ['b', 'a'])).toEqual(['a', 'b']);
  });

  test('an unwritable path warns once and keeps rotating in memory', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let t = 0;
    const store = new RotationStore({ statePath: '/nonexistent-dir/x/rotation.json', now: () => ++t });
    store.markVisited('w', 'a');
    store.markVisited('w', 'b');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.order('w', ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
  });
});
