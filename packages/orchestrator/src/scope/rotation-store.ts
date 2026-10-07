import * as fs from 'node:fs';
import { orderForRun, rotationKey, type RotationState } from '@orbital/core';

export interface RotationStoreOptions {
  /** Where the visit times persist (default in main.ts: /data/scope-rotation.json). */
  statePath?: string;
  now?: () => number;
}

/** Remembers when each orbit last visited each namespace, so a tick that cannot cover every namespace
 *  starts with the ones waiting longest (ADR 0011 D6). Persistence follows `InputGate`: tmp + rename,
 *  a missing or corrupt file starts empty, and an unwritable path warns once and continues in memory.
 *  Build ONE per process and share it across orbits (keys carry the orbit). */
export class RotationStore {
  private readonly statePath?: string;
  private readonly now: () => number;
  private readonly entries: RotationState = {};
  private lastStamp = Number.NEGATIVE_INFINITY;
  private warned = false;

  constructor(opts: RotationStoreOptions = {}) {
    this.statePath = opts.statePath;
    this.now = opts.now ?? Date.now;
    this.load();
  }

  order(orbit: string, namespaces: string[]): string[] {
    return orderForRun(namespaces, orbit, this.entries);
  }

  markVisited(orbit: string, namespace: string): void {
    // Strictly increasing, so namespaces visited within the same millisecond keep their visit order.
    this.lastStamp = Math.max(this.now(), this.lastStamp + 1);
    this.entries[rotationKey(orbit, namespace)] = this.lastStamp;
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

  // cf:shortcut: entries for deleted namespaces are never pruned; prune by age when churn makes the file large.
  private save(): void {
    if (!this.statePath) return;
    try {
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: this.entries }));
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      if (!this.warned) {
        this.warned = true;
        console.warn('[scope-rotation] could not persist state, continuing in memory:', err instanceof Error ? err.message : err);
      }
    }
  }
}
