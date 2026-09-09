import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, appendVerdict, type Verdict } from '@orbital/core';
import { VerdictStoreService, deriveOrbitStatus, type VerdictStoreEvent } from './verdict-store.service.js';

function makeVerdict(overrides: Partial<Verdict> & { id: string }): Verdict {
  return {
    severity: 'HIGH', confidence: 0.8, confidenceRationale: 'test',
    status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z',
    title: 'test verdict', whatHappened: 'test',
    timeline: [{ time: '00:00', orbit: 'Workloads', summary: 'test', detail: 'test' }],
    evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 1, costEur: 0.01, steps: [] },
    relatedVerdicts: [],
    ...overrides,
  };
}

describe('deriveOrbitStatus', () => {
  test('returns clear when no verdict is Open/Investigating for the orbit', () => {
    const resolved = makeVerdict({ id: 'VRD-1', status: 'Resolved' });
    expect(deriveOrbitStatus([resolved], 'Workloads')).toEqual({
      orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings',
    });
  });

  test('returns has-finding with the most recent unresolved verdict\'s title', () => {
    const older = makeVerdict({ id: 'VRD-1', status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 'older' });
    const newer = makeVerdict({ id: 'VRD-2', status: 'Investigating', issuedAt: '2026-09-09T01:00:00.000Z', title: 'newer' });
    const result = deriveOrbitStatus([older, newer], 'Workloads');
    expect(result).toEqual({ orbitName: 'Workloads', status: 'has-finding', findingSummary: 'newer' });
  });

  test('ignores verdicts whose timeline never touches the requested orbit', () => {
    const other = makeVerdict({
      id: 'VRD-1', status: 'Open',
      timeline: [{ time: '00:00', orbit: 'Identity', summary: 'test', detail: 'test' }],
    });
    expect(deriveOrbitStatus([other], 'Workloads').status).toBe('clear');
  });
});

describe('VerdictStoreService', () => {
  let auditLogPath: string;
  let store: VerdictStoreService;

  beforeEach(() => {
    auditLogPath = path.join(os.tmpdir(), `orbital-verdict-store-test-${Date.now()}-${Math.random()}.jsonl`);
    store = new VerdictStoreService(auditLogPath, 50);
  });

  afterEach(async () => {
    store.onModuleDestroy();
    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  });

  test('list() is empty before any verdict is appended', async () => {
    await store.onModuleInit();
    expect(store.list()).toEqual([]);
  });

  test('poll() picks up a verdict appended by a separate JsonlAuditStore instance', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await store.onModuleInit();
    expect(store.list().map((v) => v.id)).toEqual(['VRD-1']);
    expect(store.getById('VRD-1')?.id).toBe('VRD-1');
  });

  test('list() orders newest-first by append order', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await appendVerdict(writer, makeVerdict({ id: 'VRD-2' }));
    await store.onModuleInit();
    expect(store.list().map((v) => v.id)).toEqual(['VRD-2', 'VRD-1']);
  });

  test('subscribe() is notified of a verdict appended after startup', async () => {
    await store.onModuleInit();
    const writer = new JsonlAuditStore(auditLogPath);
    const events: string[] = [];
    const unsubscribe = store.subscribe((e) => events.push(e.type));
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await new Promise((r) => setTimeout(r, 150)); // > 1 poll interval (50ms)
    expect(events).toContain('verdict');
    expect(events).toContain('orbit-status');
    unsubscribe();
  });

  test('poll() emits an orbit-status event for every distinct orbit touched this tick, not just Workloads', async () => {
    await store.onModuleInit();
    const writer = new JsonlAuditStore(auditLogPath);
    const events: Array<{ type: string; status?: { orbitName: string; status: string; findingSummary: string } }> = [];
    const unsubscribe = store.subscribe((e) => events.push(e as typeof events[number]));

    // Mirrors packages/orchestrator/src/run.ts buildInconclusiveVerdict(), which tags its
    // own timeline entry orbit: 'Orchestrator'.
    await appendVerdict(
      writer,
      makeVerdict({
        id: 'VRD-ORCH-1',
        title: 'budget halt',
        timeline: [{ time: '00:00', orbit: 'Orchestrator', summary: 'budget', detail: 'Investigation halted: budget' }],
      }),
    );
    await new Promise((r) => setTimeout(r, 150)); // > 1 poll interval (50ms)

    const orbitStatusEvents = events.filter((e) => e.type === 'orbit-status');
    expect(orbitStatusEvents).toHaveLength(1);
    expect(orbitStatusEvents[0].status).toEqual({
      orbitName: 'Orchestrator',
      status: 'has-finding',
      findingSummary: 'budget halt',
    });
    unsubscribe();
  });

  test('overlapping poll ticks do not double-emit the same verdict', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    store = new VerdictStoreService(auditLogPath, 20); // interval shorter than the read delay below
    await store.onModuleInit(); // completes fast — file is empty, no entries yet

    // Now make the underlying file read artificially slow (100ms) — longer
    // than the 20ms poll interval — so several interval ticks fire and
    // (pre-fix) run poll() concurrently before the first tick's read()
    // finishes.
    const originalReadFile = fs.promises.readFile;
    const readFileSpy = vi
      .spyOn(fs.promises, 'readFile')
      .mockImplementation(async (...args: Parameters<typeof fs.promises.readFile>) => {
        await new Promise((r) => setTimeout(r, 100));
        return (originalReadFile as (...a: unknown[]) => unknown)(...args) as ReturnType<typeof fs.promises.readFile>;
      });

    try {
      const events: Array<{ type: string; verdict?: { id: string } }> = [];
      const unsubscribe = store.subscribe((e) => events.push(e as typeof events[number]));

      await appendVerdict(writer, makeVerdict({ id: 'VRD-RACE-1' }));
      // Several 20ms ticks fire while each read() is still 100ms out, giving
      // multiple concurrent, unguarded poll() calls a chance to all observe
      // the same not-yet-advanced lastSeq and all process VRD-RACE-1.
      await new Promise((r) => setTimeout(r, 400));
      unsubscribe();

      const raceVerdictEvents = events.filter((e) => e.type === 'verdict' && e.verdict?.id === 'VRD-RACE-1');
      expect(raceVerdictEvents).toHaveLength(1);
    } finally {
      readFileSpy.mockRestore();
    }
  });

  test('poll() surfaces a non-ENOENT read error as an error event instead of only logging it', async () => {
    await store.onModuleInit(); // file does not exist yet -> ENOENT is swallowed internally, no error

    const eaccesError = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const readFileSpy = vi.spyOn(fs.promises, 'readFile').mockRejectedValue(eaccesError);

    try {
      const events: VerdictStoreEvent[] = [];
      const unsubscribe = store.subscribe((e) => events.push(e));

      // Wait for at least one 50ms poll tick to run against the mocked, rejecting readFile.
      await new Promise((r) => setTimeout(r, 150));
      unsubscribe();

      const errorEvents = events.filter((e) => e.type === 'error');
      expect(errorEvents.length).toBeGreaterThanOrEqual(1);
      expect(errorEvents[0]).toEqual({ type: 'error', message: expect.stringContaining('EACCES') });
    } finally {
      readFileSpy.mockRestore();
    }
  });

  test('poll() detects a seq gap in read() entries and increments skippedEntryCount', async () => {
    // Manually construct raw AuditEntry lines with seq 1, 2, then 5 —
    // simulating that entries 3-4 were silently skipped by JsonlAuditStore's
    // own pre-existing corrupt-line handling.
    const rawEntries = [1, 2, 5].map((seq) => ({
      seq,
      hash: `hash-${seq}`,
      prevHash: seq === 1 ? 'GENESIS' : `hash-${seq - 1}`,
      timestamp: '2026-09-09T00:00:00.000Z',
      actor: 'orbital-orchestrator',
      tool: 'verdict.append',
      args: { verdict: makeVerdict({ id: `VRD-SEQ-${seq}` }) },
      decision: 'log',
    }));
    fs.writeFileSync(auditLogPath, rawEntries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

    expect(store.getSkippedEntryCount()).toBe(0);
    expect(store.getLastSkipAt()).toBeNull();

    await store.onModuleInit();

    expect(store.getSkippedEntryCount()).toBe(2); // entries seq=3 and seq=4 were missing
    expect(store.getLastSkipAt()).not.toBeNull();
  });
});
