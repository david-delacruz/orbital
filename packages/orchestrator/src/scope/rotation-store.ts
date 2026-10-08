import * as fs from 'node:fs';
import { orderForRun, rotationKey, type RotationState } from '@orbital/core';

export interface RotationStoreOptions {
  /** Where the visit times persist (default in main.ts: /data/scope-rotation.json). */
  statePath?: string;
  now?: () => number;
  /** File operations, injectable so tests can count writes and fail the commit. */
  ops?: Pick<typeof fs, 'writeFileSync' | 'renameSync'>;
}

/** Remembers when each orbit last visited each namespace, so a tick that cannot cover every namespace
 *  starts with the ones waiting longest (ADR 0011 D6). Persistence follows `InputGate`: tmp + rename,
 *  a missing or corrupt file starts empty, and an unwritable path warns once and continues in memory.
 *  Build ONE per process and share it across orbits (keys carry the orbit). */
export class RotationStore {
  private readonly statePath?: string;
  private readonly now: () => number;
  private readonly ops: Pick<typeof fs, 'writeFileSync' | 'renameSync'>;
  private readonly entries: RotationState = {};
  private lastStamp = Number.NEGATIVE_INFINITY;
  private warned = false;
  private dirty = false;

  constructor(opts: RotationStoreOptions = {}) {
    this.statePath = opts.statePath;
    this.now = opts.now ?? Date.now;
    this.ops = opts.ops ?? fs;
    this.load();
  }

  order(orbit: string, namespaces: string[]): string[] {
    return orderForRun(namespaces, orbit, this.entries);
  }

  markVisited(orbit: string, namespace: string): void {
    // Strictly increasing, so namespaces visited within the same millisecond keep their visit order.
    this.lastStamp = Math.max(this.now(), this.lastStamp + 1);
    this.entries[rotationKey(orbit, namespace)] = this.lastStamp;
    this.dirty = true;
  }

  /** Forgets this orbit's entries for namespaces that left the scope, so the file stays bounded by the live
   *  namespace count. Call only with a successfully resolved scope. */
  prune(orbit: string, inScope: string[]): void {
    const keep = new Set(inScope.map((ns) => rotationKey(orbit, ns)));
    const prefix = rotationKey(orbit, '');
    for (const key of Object.keys(this.entries)) {
      if (key.startsWith(prefix) && !keep.has(key)) {
        delete this.entries[key];
        this.dirty = true;
      }
    }
  }

  /** Persists the marks made since the last flush: once per run, never once per namespace (that would
   *  rewrite the whole file N times a tick). tmp + rename, so a crash before the rename leaves the previous
   *  file valid. */
  flush(): void {
    if (!this.dirty) return;
    this.save();
  }

  private load(): void {
    if (!this.statePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as { entries?: Record<string, unknown> };
      for (const [key, at] of Object.entries(raw.entries ?? {})) {
        if (typeof at === 'number' && Number.isFinite(at)) {
          this.entries[key] = at;
          this.lastStamp = Math.max(this.lastStamp, at);
        }
      }
    } catch {
      // No state yet, or unreadable: start empty. The cost is one extra rotation pass.
    }
  }

  private save(): void {
    if (!this.statePath) return;
    try {
      const tmp = `${this.statePath}.tmp`;
      this.ops.writeFileSync(tmp, JSON.stringify({ version: 1, entries: this.entries }));
      this.ops.renameSync(tmp, this.statePath);
      this.dirty = false;
    } catch (err) {
      if (!this.warned) {
        this.warned = true;
        console.warn('[scope-rotation] could not persist state, continuing in memory:', err instanceof Error ? err.message : err);
      }
    }
  }
}
