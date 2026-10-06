import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  JsonlAuditStore, appendVerdict, appendApprovalEvent, DEFAULT_INVESTIGATION_TIMEOUT_MS,
  type Verdict, type RemediationAction,
} from '@orbital/core';
import {
  VerdictStoreService, deriveOrbitStatus, computeOrchestratorHealth, type VerdictStoreEvent,
} from './verdict-store.service.js';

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

  // ---------------------------------------------------------------------------
  // REM-FIX MEDIUM (post-close holistic recheck, finding 5): VerdictStoreService only ever
  // reads -- it must construct its underlying JsonlAuditStore in read-only mode so it never
  // holds the single-writer advisory lock, permanently blocking every orchestrator restart's
  // real writer instance with a non-actionable EEXIST warning for the server pod's entire
  // lifetime.
  // ---------------------------------------------------------------------------

  test('constructs its underlying JsonlAuditStore read-only -- a real writer instance never sees an advisory-lock warning caused by this service', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await store.onModuleInit(); // constructs+uses the internal JsonlAuditStore

    const writer = new JsonlAuditStore(auditLogPath); // the real single writer for this file

    const lockWarns = warnSpy.mock.calls.filter(
      (args) => typeof args[0] === 'string' && args[0].includes('advisory lock'),
    );
    expect(lockWarns.length).toBe(0);
    expect(fs.existsSync(`${auditLogPath}.lock`)).toBe(true); // the writer still acquired it
    void writer;
    warnSpy.mockRestore();
  });

  // ---------------------------------------------------------------------------
  // REM-FIX CRITICAL (post-close holistic recheck, finding 1): a torn-write fragment glued to
  // the next real append is skipped by JsonlAuditStore.read() WITHOUT a seq jump (the new
  // entry's seq reuses the lost entry's would-be seq) -- the pre-fix seq-gap-arithmetic
  // detector (`entry.seq > lastSeq + 1`) misses this pattern entirely. The fix must surface it
  // via JsonlAuditStore's own per-read skip signal instead.
  // ---------------------------------------------------------------------------

  test('getSkippedEntryCount() surfaces a non-zero skip when a torn-write fragment causes a corrupt line, even though the reused seq produces no seq gap', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await store.onModuleInit();
    expect(store.getSkippedEntryCount()).toBe(0);

    // Simulate a crash mid-write: raw bytes with no trailing newline.
    fs.appendFileSync(auditLogPath, '{"seq":2,"partial-write-truncated-by-oom-kil');
    const second = await appendVerdict(writer, makeVerdict({ id: 'VRD-2' }));
    // Confirms the premise this test exists to cover: the reused seq produces NO gap
    // (2 is not > lastSeq(1) + 1).
    expect(second.seq).toBe(2);

    await new Promise((r) => setTimeout(r, 150)); // > 1 poll interval (50ms)

    expect(store.getSkippedEntryCount()).toBeGreaterThan(0);
    expect(store.getLastSkipAt()).not.toBeNull();
  });

  test('one permanent corrupt line is counted once, not once per poll, and lastSkipAt does not keep moving', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    // A zero-filled hole such as an unclean shutdown leaves behind.
    fs.appendFileSync(auditLogPath, '\u0000'.repeat(64) + '\n');
    await store.onModuleInit();
    const first = store.getSkippedEntryCount();
    expect(first).toBe(1);
    const firstAt = store.getLastSkipAt();

    await new Promise((r) => setTimeout(r, 250)); // several poll intervals (50ms) re-reading the same file

    expect(store.getSkippedEntryCount()).toBe(1);
    expect(store.getLastSkipAt()).toBe(firstAt);
  });

  test('a corrupt line that appears LATER is still counted and moves lastSkipAt', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    fs.appendFileSync(auditLogPath, '\u0000'.repeat(64) + '\n');
    await store.onModuleInit();
    expect(store.getSkippedEntryCount()).toBe(1);

    fs.appendFileSync(auditLogPath, '{"torn-again"\n');
    await new Promise((r) => setTimeout(r, 200));

    expect(store.getSkippedEntryCount()).toBe(2);
  });

  // ---------------------------------------------------------------------------
  // REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): JsonlAuditStore.verifyChain() had zero
  // production callers -- correctly implemented and unit-tested in packages/core, but nothing
  // in packages/server or packages/orchestrator ever called it. It checks hash-chain integrity
  // (tamper/corruption detection), a signal getSkippedEntryCount()/getLastSkipAt() (which only
  // detect unparseable lines) do not provide.
  // ---------------------------------------------------------------------------

  test('getChainIntegrity() is null before the first poll runs verifyChain()', () => {
    expect(store.getChainIntegrity()).toBeNull();
  });

  test('runs verifyChain() on the first poll and reports a valid, uncorrupted chain', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await store.onModuleInit();

    const integrity = store.getChainIntegrity();
    expect(integrity?.valid).toBe(true);
    expect(integrity?.corruptionDetected).toBe(false);
    expect(integrity?.checkedAt).not.toBeNull();
  });

  test('reports corruptionDetected via getChainIntegrity() when a torn-write fragment was skipped, consolidating the same signal getSkippedEntryCount() already exposes', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    fs.appendFileSync(auditLogPath, '{"seq":2,"partial-write-truncated-by-oom-kil');
    await appendVerdict(writer, makeVerdict({ id: 'VRD-2' }));

    await store.onModuleInit();

    expect(store.getChainIntegrity()?.corruptionDetected).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // P5.3: a retention-sweep rotation (rotateIfExpired(), packages/core, P5.1) renames the live
  // file away and restarts the chain at seq=1. The pre-fix ranged read({ fromSeq: lastSeq + 1 })
  // would permanently filter out every post-rotation entry (all have seq <= this.lastSeq),
  // silently freezing the UI's verdict feed forever.
  // ---------------------------------------------------------------------------

  test('self-heals within a few poll ticks after the live file is rotated away and a fresh chain restarts at seq=1', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-before-rotation' }));
    await store.onModuleInit(); // first poll — picks up VRD-before-rotation, starts the internal 50ms timer
    expect(store.list().map((v) => v.id)).toEqual(['VRD-before-rotation']);

    // Simulate rotateIfExpired() (packages/core, P5.1): rename the live file away wholesale.
    fs.renameSync(auditLogPath, `${auditLogPath}.archived.rotated.jsonl`);
    // The next append() on the SAME `writer` instance (reused, not a new JsonlAuditStore) restarts
    // the chain at seq=1 in a freshly-recreated file — exactly what a real orchestrator process
    // does: packages/orchestrator/src/main.ts constructs exactly ONE JsonlAuditStore for the
    // entire process lifetime (`const store = new JsonlAuditStore(...)`, passed as
    // `runConfig.store` into every scheduler tick), so rotateIfExpired() and every subsequent
    // append() always run mutex-serialized through that one instance, never a fresh one (see P5.1).
    await appendVerdict(writer, makeVerdict({ id: 'VRD-after-rotation' }));

    await new Promise((r) => setTimeout(r, 150)); // > 2 poll intervals (50ms each) — let the internal timer fire

    const ids = store.list().map((v) => v.id);
    expect(ids).toContain('VRD-before-rotation'); // never lost from the in-memory cache
    expect(ids).toContain('VRD-after-rotation'); // new segment's entries are NOT silently dropped forever

    fs.rmSync(`${auditLogPath}.archived.rotated.jsonl`, { force: true }); // extra file — not covered by the shared afterEach
  });

  // ---------------------------------------------------------------------------
  // REM-FIX HIGH (silent-failure-hunter review of 54a28d4): rotation-detection and
  // entry-processing/emission were interleaved in a single forward pass, but the cursor reset
  // only happened AFTER the pass completed. When the post-rotation segment already has MORE
  // entries than the pre-rotation lastSeq (M > N) by the time a tick runs -- e.g. a verdict
  // burst landing right after rotation -- entries past the rotation-marker position satisfied
  // `entry.seq > this.lastSeq` against the still-STALE lastSeq within that same tick, got
  // emitted as "new", and then got reprocessed and emitted AGAIN once the reset actually took
  // effect next tick. Caching is idempotent (`cache.has()` guard), but the listener-emission
  // call had no equivalent guard.
  // ---------------------------------------------------------------------------

  test('does not double-emit a "verdict" event for any post-rotation verdict when the new segment already has more entries than the pre-rotation lastSeq (M > N)', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-before-rotation' })); // N=1
    store = new VerdictStoreService(auditLogPath, 300); // long interval -- keep all 3 post-rotation appends inside one read
    await store.onModuleInit(); // first poll — picks up VRD-before-rotation, lastSeq=1
    expect(store.list().map((v) => v.id)).toEqual(['VRD-before-rotation']);

    const events: Array<{ type: string; verdict?: { id: string } }> = [];
    const unsubscribe = store.subscribe((e) => events.push(e as typeof events[number]));

    // Simulate rotateIfExpired() (packages/core, P5.1): rename the live file away wholesale.
    fs.renameSync(auditLogPath, `${auditLogPath}.archived.rotated.jsonl`);
    // Post-rotation segment reaches M=3 entries — more than the pre-rotation N=1 — all landing
    // well before the next 300ms poll tick fires, reproducing a verdict burst right after
    // rotation: the new file's seq resets to 1, so the entry AT seq=1 is the rotation marker,
    // but seq=2 and seq=3 satisfy `entry.seq > this.lastSeq` against the still-stale lastSeq=1
    // within that SAME read.
    await appendVerdict(writer, makeVerdict({ id: 'VRD-after-1' }));
    await appendVerdict(writer, makeVerdict({ id: 'VRD-after-2' }));
    await appendVerdict(writer, makeVerdict({ id: 'VRD-after-3' }));

    await new Promise((r) => setTimeout(r, 900)); // several poll ticks — let self-heal fully settle
    unsubscribe();

    const verdictEvents = events.filter((e) => e.type === 'verdict');
    const counts = new Map<string, number>();
    for (const e of verdictEvents) counts.set(e.verdict!.id, (counts.get(e.verdict!.id) ?? 0) + 1);

    expect(counts.get('VRD-after-1')).toBe(1);
    expect(counts.get('VRD-after-2')).toBe(1);
    expect(counts.get('VRD-after-3')).toBe(1);

    fs.rmSync(`${auditLogPath}.archived.rotated.jsonl`, { force: true }); // extra file — not covered by the shared afterEach
  });

  // ---------------------------------------------------------------------------
  // Phase 6: relay approval-lifecycle entries (remediation.requested/approved/...) alongside
  // the existing verdict.append handling, so `server` can surface them over SSE.
  // ---------------------------------------------------------------------------

  test('poll() emits a remediation-status event for an approval-lifecycle entry in the evidence log', async () => {
    await store.onModuleInit();
    const writer = new JsonlAuditStore(auditLogPath);
    const events: VerdictStoreEvent[] = [];
    const unsubscribe = store.subscribe((e) => events.push(e));

    const action: RemediationAction = { type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: 'bad-binding' };
    await appendApprovalEvent(writer, {
      type: 'requested', approvalId: 'apr-1', verdictId: 'VRD-1', action,
      timestamp: '2026-09-09T00:00:00.000Z',
    });

    await new Promise((r) => setTimeout(r, 150)); // > 1 poll interval (50ms)
    unsubscribe();

    const remediationEvents = events.filter((e) => e.type === 'remediation-status');
    expect(remediationEvents).toHaveLength(1);
    expect(remediationEvents[0]).toEqual({
      type: 'remediation-status',
      event: {
        type: 'requested', approvalId: 'apr-1', verdictId: 'VRD-1', action,
        timestamp: '2026-09-09T00:00:00.000Z',
        by: undefined, outcome: undefined, errorMessage: undefined, channel: undefined,
      },
    });
  });

  test('poll() does not emit remediation-status for an ordinary verdict.append entry', async () => {
    await store.onModuleInit();
    const writer = new JsonlAuditStore(auditLogPath);
    const events: VerdictStoreEvent[] = [];
    const unsubscribe = store.subscribe((e) => events.push(e));

    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await new Promise((r) => setTimeout(r, 150));
    unsubscribe();

    expect(events.some((e) => e.type === 'remediation-status')).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // REM-FIX CRITICAL (cycle 5): parseApprovalEventFromEntry() throws via zod's .parse() on any
  // entry whose `args` don't match ApprovalLifecycleEventArgsSchema (a JSON-valid-but-
  // schema-invalid approval-lifecycle log line -- the same torn-write/partial-write corruption
  // class already defended against for verdict entries a few lines below). Pre-fix, the call was
  // unguarded, so that throw propagated out of the whole per-entry loop to poll()'s OUTER catch
  // (reserved for genuine I/O failures), which emits {type:'error'} to every listener --
  // events.controller.ts turns that into subscriber.error(), closing the SSE connection for
  // every connected UI client over one malformed approval-lifecycle entry.
  // ---------------------------------------------------------------------------

  test('poll() skips a schema-invalid approval-lifecycle entry instead of surfacing it as a fatal error, and still emits the valid verdict that follows it in the same batch', async () => {
    await store.onModuleInit();
    const writer = new JsonlAuditStore(auditLogPath);
    const events: VerdictStoreEvent[] = [];
    const unsubscribe = store.subscribe((e) => events.push(e));

    // Schema-invalid: missing required `verdictId` and `action` fields --
    // ApprovalLifecycleEventArgsSchema.parse() throws on this.
    await writer.append({
      timestamp: '2026-09-09T00:00:00.000Z',
      actor: 'orbital-remediation-executor',
      tool: 'remediation.requested',
      args: { approvalId: 'apr-1' },
      decision: 'require_approval',
    });
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));

    await new Promise((r) => setTimeout(r, 150)); // > 1 poll interval (50ms)
    unsubscribe();

    const errorEvents = events.filter((e) => e.type === 'error');
    expect(errorEvents).toEqual([]);
    const verdictEvents = events.filter((e) => e.type === 'verdict');
    expect(verdictEvents).toHaveLength(1);
    expect((verdictEvents[0] as { verdict: { id: string } }).verdict.id).toBe('VRD-1');
  });
});

describe('computeOrchestratorHealth', () => {
  test('not degraded when no entry has been seen yet (lastEntryAt is null)', () => {
    expect(computeOrchestratorHealth(null, 60_000, 1_000)).toEqual({
      degraded: false, lastEntryAt: null, msSinceLastEntry: null, scheduleIntervalMs: 60_000,
    });
  });

  test('not degraded when the most recent entry is within the staleness threshold', () => {
    const now = new Date('2026-09-09T00:05:00.000Z').getTime();
    const lastEntryAt = '2026-09-09T00:04:00.000Z'; // 1 min ago, interval 1 min
    const result = computeOrchestratorHealth(lastEntryAt, 60_000, now);
    expect(result.degraded).toBe(false);
  });

  test('degraded once the most recent entry is older than the staleness threshold', () => {
    const now = new Date('2026-09-09T00:10:00.000Z').getTime();
    const lastEntryAt = '2026-09-09T00:00:00.000Z'; // 10 min ago, interval 1 min -> 10x
    const result = computeOrchestratorHealth(lastEntryAt, 60_000, now);
    expect(result.degraded).toBe(true);
    expect(result.lastEntryAt).toBe(lastEntryAt);
    expect(result.msSinceLastEntry).toBe(10 * 60_000);
    expect(result.scheduleIntervalMs).toBe(60_000);
  });

  // ---------------------------------------------------------------------------
  // REM-FIX MEDIUM (recheck of 44fcdb5): STALENESS_MULTIPLIER=2.5 was never reconciled
  // against DEFAULT_INVESTIGATION_TIMEOUT_MS (120_000ms, packages/orchestrator/src/run.ts). A
  // short ORBITAL_SCHEDULE_INTERVAL_MS (below ~48s) made 2.5x that interval fall below a
  // single investigation's own timeout, so the staleness banner could false-positive during a
  // normal, still-in-progress single run.
  // ---------------------------------------------------------------------------

  test('is NOT degraded during a normal single investigation run even with a short schedule interval, where a naive 2.5x-of-interval threshold would false-positive', () => {
    // scheduleIntervalMs=10_000 -> naive 2.5x threshold is 25_000ms, well under a single
    // investigation's own DEFAULT_INVESTIGATION_TIMEOUT_MS (120_000ms) -- an investigation
    // still legitimately running at 100s must not be reported as orchestrator-degraded.
    const lastEntryAt = new Date(0).toISOString();
    const now = 100_000; // 100s since the last entry -- inside a normal investigation's own timeout
    const result = computeOrchestratorHealth(lastEntryAt, 10_000, now);
    expect(result.degraded).toBe(false);
  });

  test('is degraded once elapsed time exceeds the investigation-timeout floor, even with a short schedule interval', () => {
    const lastEntryAt = new Date(0).toISOString();
    const now = DEFAULT_INVESTIGATION_TIMEOUT_MS + 60_000; // well past timeout + any reasonable margin
    const result = computeOrchestratorHealth(lastEntryAt, 10_000, now);
    expect(result.degraded).toBe(true);
  });

  test('the investigation-timeout floor never lowers the threshold below the naive multiplier result for a normal-sized interval', () => {
    // scheduleIntervalMs=60_000 (the project default) -> naive 2.5x threshold is 150_000ms,
    // already above DEFAULT_INVESTIGATION_TIMEOUT_MS + any reasonable margin -- this case must
    // behave exactly as before the fix.
    const lastEntryAt = new Date(0).toISOString();
    const now = 140_000; // inside the naive 150_000ms threshold
    const result = computeOrchestratorHealth(lastEntryAt, 60_000, now);
    expect(result.degraded).toBe(false);
  });
});

describe('VerdictStoreService.getOrchestratorHealth()', () => {
  let auditLogPath: string;
  let store: VerdictStoreService;

  beforeEach(() => {
    auditLogPath = path.join(os.tmpdir(), `orbital-verdict-store-health-test-${Date.now()}-${Math.random()}.jsonl`);
    store = new VerdictStoreService(auditLogPath, 50);
  });

  afterEach(() => {
    store.onModuleDestroy();
    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  });

  test('reflects the most recently seen entry timestamp after a poll', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1', issuedAt: '2026-09-09T00:00:00.000Z' }));
    await store.onModuleInit();

    const health = store.getOrchestratorHealth(new Date('2026-09-09T00:00:30.000Z').getTime());
    expect(health.lastEntryAt).toBe('2026-09-09T00:00:00.000Z');
    expect(health.degraded).toBe(false);
  });

  test('emits an orchestrator-health event on every poll tick, independent of whether any new verdict arrived', async () => {
    await store.onModuleInit();
    const events: VerdictStoreEvent[] = [];
    const unsubscribe = store.subscribe((e) => events.push(e));

    await new Promise((r) => setTimeout(r, 150)); // > 1 poll interval (50ms), no new verdicts
    unsubscribe();

    const healthEvents = events.filter((e) => e.type === 'orchestrator-health');
    expect(healthEvents.length).toBeGreaterThan(0);
  });
});
