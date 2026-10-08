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
  const realOps = () => ({ writeFileSync: fs.writeFileSync, renameSync: fs.renameSync });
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

  test('markVisited only marks in memory; flush persists {version:1, entries} once via tmp and rename, and a new store reads it back', () => {
    const file = tmp();
    const ops = realOps();
    const store = new RotationStore({ statePath: file, now: () => 42, ops });
    const write = vi.spyOn(ops, 'writeFileSync');
    store.markVisited('workloads', 'team-a');
    store.markVisited('workloads', 'team-b');
    expect(fs.existsSync(file)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    store.flush();
    expect(write).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved.version).toBe(1);
    expect(Object.keys(saved.entries).sort()).toEqual(['workloads/team-a', 'workloads/team-b']);
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    const again = new RotationStore({ statePath: file, now: () => 100 });
    expect(again.order('workloads', ['team-a', 'team-b', 'team-c'])).toEqual(['team-c', 'team-a', 'team-b']);
  });

  test('flush with nothing new does not touch the disk', () => {
    const file = tmp();
    const ops = realOps();
    const store = new RotationStore({ statePath: file, ops });
    const write = vi.spyOn(ops, 'writeFileSync');
    store.flush();
    store.markVisited('w', 'a');
    store.flush();
    store.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });

  test('N visits cost one write, not N (no quadratic disk traffic)', () => {
    const ops = realOps();
    const store = new RotationStore({ statePath: tmp(), ops });
    const write = vi.spyOn(ops, 'writeFileSync');
    for (let i = 0; i < 500; i++) store.markVisited('w', `ns-${i}`);
    store.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });

  test('a crash before flush leaves the previous file intact and valid', () => {
    const file = tmp();
    const first = new RotationStore({ statePath: file, now: () => 7 });
    first.markVisited('w', 'a');
    first.flush();
    const before = fs.readFileSync(file, 'utf8');
    const second = new RotationStore({ statePath: file, now: () => 9 });
    second.markVisited('w', 'b'); // process dies here: no flush
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(JSON.parse(before)).toEqual({ version: 1, entries: { 'w/a': 7 } });
  });

  test('a failed commit leaves the previous file intact (tmp is written first, rename is the commit)', () => {
    const file = tmp();
    const ops = realOps();
    const store = new RotationStore({ statePath: file, now: () => 7, ops });
    store.markVisited('w', 'a');
    store.flush();
    const before = fs.readFileSync(file, 'utf8');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(ops, 'renameSync').mockImplementation(() => {
      throw new Error('disk full');
    });
    store.markVisited('w', 'b');
    store.flush();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  test('prune drops the orbit entries of namespaces no longer in scope and keeps other orbits', () => {
    const file = tmp();
    const store = new RotationStore({ statePath: file, now: () => 1 });
    store.markVisited('workloads', 'a');
    store.markVisited('workloads', 'deleted');
    store.markVisited('network', 'deleted');
    store.prune('workloads', ['a', 'b']);
    store.flush();
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).entries).sort()).toEqual(['network/deleted', 'workloads/a']);
  });

  test('prune of nothing changes nothing and does not mark the store dirty', () => {
    const ops = realOps();
    const store = new RotationStore({ statePath: tmp(), ops });
    store.markVisited('w', 'a');
    store.flush();
    const write = vi.spyOn(ops, 'writeFileSync');
    store.prune('w', ['a']);
    store.flush();
    expect(write).not.toHaveBeenCalled();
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
    store.flush();
    store.markVisited('w', 'b');
    store.flush();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.order('w', ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
  });
});
