// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/audit-log/src/jsonl-store.ts
import * as fs from 'fs';
import { AuditEntry, AuditEntryInput, AuditRange, AuditStore } from './types';
import { GENESIS_HASH, computeEntryHash } from './hash';

/**
 * REM-FIX MEDIUM: module-level (not per-instance) registry of advisory lock
 * paths owned by THIS process, so a single set of process-level 'exit' /
 * 'SIGINT' / 'SIGTERM' handlers can clean up every lock file this process
 * created — regardless of how many JsonlAuditStore instances were
 * constructed — without piling up a new listener per instance (which would
 * trip Node's MaxListenersExceededWarning in tests that construct many
 * instances).
 */
const ownedLockPaths = new Set<string>();
let lockCleanupHandlersRegistered = false;

function cleanupOwnedLockFiles(): void {
  for (const lockPath of ownedLockPaths) {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Best-effort: the file may already be gone, or unremovable. Never
      // throw from a teardown handler.
    }
  }
  ownedLockPaths.clear();
}

function registerLockCleanupHandlers(): void {
  if (lockCleanupHandlersRegistered) return;
  lockCleanupHandlersRegistered = true;
  // 'exit' covers normal completion and explicit process.exit() calls.
  process.on('exit', cleanupOwnedLockFiles);
  // SIGINT/SIGTERM do NOT fire 'exit' via Node's default handling unless a
  // listener is registered, so they need their own handlers. Once any
  // listener is added for these signals, Node no longer exits by default,
  // so the handler must call process.exit() itself to preserve normal
  // Ctrl+C / `kill` behavior (128 + signal number, matching shell
  // convention).
  process.on('SIGINT', () => {
    cleanupOwnedLockFiles();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanupOwnedLockFiles();
    process.exit(143);
  });
}

export interface RotateResult { rotated: boolean; rotatedTo?: string; }

/** Pure — no I/O. See rotateIfExpired()'s own doc comment for the full chain-safety rationale. */
export function shouldRotate(oldestEntryTimestamp: string, maxAgeMs: number, nowMs: number): boolean {
  if (maxAgeMs <= 0) return false;
  return nowMs - new Date(oldestEntryTimestamp).getTime() > maxAgeMs;
}

export interface JsonlAuditStoreOptions {
  /**
   * ORBITAL_AUDIT_HMAC_KEY (see hmac-key.ts) — required for regulated contexts (PCI-DSS / FFIEC).
   * Without it, an attacker with file write access can forge the chain by
   * recomputing plain SHA-256 hashes. Set this to a server-side secret that
   * is never stored in the JSONL file.
   */
  hmacKey?: string;
  /**
   * REM-FIX MEDIUM (post-close holistic recheck): a read-only consumer (e.g. a
   * dashboard-serving gateway that only ever calls read()/verifyChain(), never append()) has
   * no business holding the single-writer advisory lock -- skip acquiring it entirely. Every
   * `JsonlAuditStore` used purely for polling/reading should set this so a real writer
   * instance targeting the same file never sees a permanently-true, non-actionable EEXIST
   * warning.
   */
  readOnly?: boolean;
}

/** Mutable, per-`read()`-call stats the caller can pass in to learn whether ANY line was
 *  skipped as unparseable/corrupt during that call -- a direct signal instead of having to
 *  infer it from seq arithmetic (which misses the SEQ-REUSE corruption pattern: a torn-write
 *  fragment glued to the next entry is skipped without ever advancing the seq counter, so a
 *  gap-based detector sees nothing). A plain object (not an instance field) so concurrent
 *  read() calls never share/clobber each other's counts. */
export interface ReadStats {
  skippedLines: number;
}

/**
 * REM-FIX HIGH-1: JsonlAuditStore's `mutex` above only serializes appends
 * WITHIN one instance/process — it does NOT protect against a second
 * instance (in this process or another process) targeting the same
 * `filePath` concurrently. Two writers can race on `_readTail()` then
 * `fs.appendFileSync()` (TOCTOU on `seq`/`prevHash`), corrupting the hash
 * chain. CONSTRAINT: one process, one JsonlAuditStore instance per
 * filePath for WRITES. A construction-time advisory lock file
 * (`${filePath}.lock`) detects and warns about a second instance targeting
 * the same file — it is deliberately non-blocking (never throws) and is
 * NOT full OS-level locking or a distributed lock; it is a same-process-tree
 * advisory sufficient for this local/demo-scale feature. A read-only
 * instance (e.g. a dashboard-serving gateway reading the same file a proxy
 * writes to) will also trigger this warning; that is an expected,
 * documented trade-off, not a bug.
 *
 * REM-FIX MEDIUM (cycle 2) -- PROCESS-LEVEL SIGNAL HANDLERS, READ THIS
 * BEFORE ADDING YOUR OWN SIGINT/SIGTERM HANDLER: constructing a
 * JsonlAuditStore registers process-level SIGINT/SIGTERM handlers (see
 * registerLockCleanupHandlers above) that call process.exit(130) /
 * process.exit(143) after best-effort lock-file cleanup. This audit-log
 * module is a LIBRARY imported into host processes (e.g. apps/gateway,
 * packages/mcp-proxy) -- it does not know about, and cannot coordinate
 * with, any graceful-shutdown handler a host app registers on the same
 * signals (draining connections, flushing other state, etc.). Node invokes
 * listeners for a given signal in registration order but does not run them
 * concurrently or wait for async work between them, so if this library's
 * handler runs first and calls process.exit(), a host handler registered
 * afterward may never finish -- or run at all, depending on ordering. No
 * active conflict exists today (no host app in this repo currently
 * registers its own SIGINT/SIGTERM handler), but any future host app that
 * adds one MUST be aware this library also owns these signals.
 */
export class JsonlAuditStore implements AuditStore {
  private filePath: string;
  private hmacKey?: string;
  // Serial append gate — ensures concurrent callers produce monotonic seq with
  // unbroken hash chain. Each call chains onto the prior promise so _doAppend
  // is never interleaved.
  private mutex: Promise<void> = Promise.resolve();

  constructor(filePath: string, options?: JsonlAuditStoreOptions) {
    this.filePath = filePath;
    this.hmacKey = options?.hmacKey;
    if (!this.hmacKey) {
      // warn: without hmacKey, chain can be forged by an attacker with file write access
      console.warn(
        '[SHIELD] JsonlAuditStore: hmacKey not set — chain can be forged by file-write attacker. ' +
        'Set ORBITAL_AUDIT_HMAC_KEY (chart: evidenceLog.hmac.existingSecret) in production.'
      );
    }
    // REM-FIX MEDIUM: a read-only consumer never writes, so it has no business holding (or
    // contending for) the single-writer advisory lock -- see JsonlAuditStoreOptions.readOnly.
    if (!options?.readOnly) {
      this._acquireAdvisoryLock();
    }
  }

  /**
   * REM-FIX HIGH-1: best-effort, non-blocking advisory lock. Creates
   * `${filePath}.lock` exclusively (fails with EEXIST if it already
   * exists) — a simple, always-on signal that some JsonlAuditStore instance
   * has already claimed this filePath. Never throws: a pre-existing lock
   * file, or any other filesystem error acquiring it, only logs a warning.
   *
   * REM-FIX MEDIUM: on successful acquisition (this instance actually
   * created the file — not the EEXIST "someone else already owns it"
   * case), the path is registered for best-effort removal on process
   * 'exit'/SIGINT/SIGTERM (see registerLockCleanupHandlers above).
   * Residual limitation: this cannot run on SIGKILL (uncatchable) or a
   * hard crash/power loss — a lock file left behind by one of those must
   * still be removed manually. This is an accepted trade-off for a
   * local/demo-scale advisory lock, not a correctness guarantee.
   */
  private _acquireAdvisoryLock(): void {
    const lockPath = `${this.filePath}.lock`;
    try {
      fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
      ownedLockPaths.add(lockPath);
      registerLockCleanupHandlers();
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code === 'EEXIST') {
        console.warn(
          `[SHIELD] JsonlAuditStore: advisory lock file already exists at "${lockPath}" — ` +
          `another JsonlAuditStore instance (this or another process) may already be targeting ` +
          `"${this.filePath}". JsonlAuditStore supports one process, one instance per file for ` +
          `writes; concurrent writers can race on seq/prevHash. This warning is expected and ` +
          `harmless for a read-only instance (e.g. a gateway route reading the same file a proxy ` +
          `writes to).`
        );
      } else {
        console.warn(
          `[SHIELD] JsonlAuditStore: could not create advisory lock file at "${lockPath}" — continuing without lock protection:`,
          err
        );
      }
    }
  }

  async append(input: AuditEntryInput): Promise<AuditEntry> {
    // Build a new serialized execution slot and return its result
    let resolveSlot!: (entry: AuditEntry) => void;
    let rejectSlot!: (err: unknown) => void;
    const result = new Promise<AuditEntry>((res, rej) => {
      resolveSlot = res;
      rejectSlot = rej;
    });

    this.mutex = this.mutex
      .then(() => this._doAppend(input))
      .then(resolveSlot, rejectSlot)
      // Swallow so the chain doesn't break on error for later callers
      .catch(() => undefined);

    return result;
  }

  /**
   * Time-based retention rotation. Chained through the SAME `this.mutex` promise chain as
   * append() (see the class's own mutex doc comment) so a rotation can never race an in-flight
   * _doAppend() on this instance -- JavaScript's single-threaded execution plus the mutex's
   * FIFO .then() ordering guarantees strict serialization, never interleaving. Never edits any
   * existing entry's bytes: only a whole-file fs.renameSync() when triggered, otherwise a no-op.
   * The renamed-away live path is picked back up automatically by the NEXT append()'s
   * _readTail() (already treats a missing file as "start fresh at seq=1/GENESIS_HASH" -- no
   * change needed there).
   *
   * SINGLE-WRITER CONSTRAINT: this method must only ever be called from the single
   * process/instance that owns the live file for writing (per this repo's retention plan's own
   * "Durable Decisions": rotation runs only inside `packages/orchestrator`; `packages/server`'s
   * `VerdictStoreService` stays strictly read-only and never calls this method). `this.mutex`
   * only serializes calls made through THIS instance -- it does NOT prevent a second
   * `JsonlAuditStore` instance (same or another process) targeting the same `filePath` from
   * calling `rotateIfExpired()` concurrently and renaming the live file out from under a real
   * writer mid-append. This is a known, accepted limitation of the advisory (non-blocking) lock
   * documented on the class itself -- a real fix would need OS-level file locking, which is out
   * of scope here. Do not add a second writer/rotator for the same file.
   */
  async rotateIfExpired(maxAgeMs: number, now: number = Date.now()): Promise<RotateResult> {
    let resolveSlot!: (r: RotateResult) => void;
    let rejectSlot!: (err: unknown) => void;
    const result = new Promise<RotateResult>((res, rej) => { resolveSlot = res; rejectSlot = rej; });
    this.mutex = this.mutex
      .then(() => this._doRotateIfExpired(maxAgeMs, now))
      .then(resolveSlot, rejectSlot)
      .catch(() => undefined);
    return result;
  }

  private _doRotateIfExpired(maxAgeMs: number, now: number): RotateResult {
    if (maxAgeMs <= 0) return { rotated: false };
    if (!fs.existsSync(this.filePath)) return { rotated: false };
    const content = fs.readFileSync(this.filePath, 'utf8');
    const lines = content.split('\n').filter((l) => l.trim());
    // REM-FIX CRITICAL: scan the WHOLE file and take the TRUE minimum timestamp across every
    // parsed entry -- not just the first parseable line. AuditEntryInput.timestamp is
    // caller-supplied (captured before an async round-trip, appended only after), and
    // scheduler.ts's tick is fire-and-forget against this store's shared mutex, so a
    // faster later-tick append can land in the file BEFORE a slower earlier-tick one's. The
    // positionally-first line is therefore not provably the chronologically-oldest entry.
    let oldestTimestampMs: number | undefined;
    for (const line of lines) {
      try {
        const ts = new Date((JSON.parse(line) as AuditEntry).timestamp).getTime();
        // REM-FIX CRITICAL: a syntactically-valid-but-semantically-invalid timestamp (valid
        // JSON, e.g. {"timestamp":"garbage",...}) parses fine but produces NaN here. Without
        // this guard, once `oldestTimestampMs` is initialized to NaN, `NaN < x` is always false
        // in JS, so no later valid entry can ever overwrite it -- poisoning the min-tracking
        // loop permanently and making `new Date(NaN).toISOString()` below throw. Skip it exactly
        // like a JSON.parse failure -- it still counts toward the "every line unparseable"
        // warning below (via `lines.length > 0` when no entry ever sets `oldestTimestampMs`).
        if (Number.isNaN(ts)) continue;
        if (oldestTimestampMs === undefined || ts < oldestTimestampMs) oldestTimestampMs = ts;
      } catch {
        continue; // tolerate a corrupt line anywhere in the file, matching read()'s own skip contract
      }
    }
    const oldestTimestamp = oldestTimestampMs === undefined ? undefined : new Date(oldestTimestampMs).toISOString();
    if (!oldestTimestamp) {
      if (lines.length > 0) {
        // REM-FIX HIGH: every line in the live file failed JSON.parse -- without this warning,
        // { rotated: false } is indistinguishable from the legitimate "nothing needs rotating
        // yet" case. Matches read()'s / _readTail()'s own established warn-on-skip convention.
        console.warn(
          `[SHIELD] JsonlAuditStore: rotateIfExpired() found no parseable entries in "${this.filePath}" ` +
          `(${lines.length} line(s), all unparseable) — retention cannot determine age, no-op this tick`
        );
      }
      return { rotated: false };
    }
    if (!shouldRotate(oldestTimestamp, maxAgeMs, now)) return { rotated: false };
    const rotatedTo = `${this.filePath}.${new Date(now).toISOString().replace(/[:.]/g, '-')}.rotated.jsonl`;
    fs.renameSync(this.filePath, rotatedTo);
    return { rotated: true, rotatedTo };
  }

  private _safeSerializeArgs(args: Record<string, unknown>): Record<string, unknown> {
    try {
      JSON.stringify(args);
      return args;
    } catch {
      return {
        _serializationError:
          'args contained non-serializable value — original args dropped for audit safety',
      };
    }
  }

  private async _doAppend(input: AuditEntryInput): Promise<AuditEntry> {
    const { seq, prevHash } = this._readTail();

    // C1 fix: Strip protected fields before spread — Omit<> is compile-time only.
    // Runtime callers (JS callers, `as any` casts, deserialized JSON) can inject
    // seq/prevHash/hash; strip them so store-computed values always win.
    const {
      seq: _s,
      hash: _h,
      prevHash: _p,
      ...safeInput
    } = input as Record<string, unknown>;

    // C3 fix: Defensively serialize args before building the entry.
    // A circular reference in args would cause JSON.stringify(full) to throw,
    // silently dropping the audit entry. Catch it here instead.
    const safeArgs = this._safeSerializeArgs(
      (safeInput as AuditEntryInput).args ?? {}
    );

    const entryWithoutHash: Omit<AuditEntry, 'hash'> = {
      ...(safeInput as AuditEntryInput),
      args: safeArgs,
      seq,       // store-computed; always wins
      prevHash,  // store-computed; always wins
    };
    const hash = computeEntryHash(entryWithoutHash, this.hmacKey);
    const full: AuditEntry = { ...entryWithoutHash, hash };
    // REM-FIX CRITICAL (post-close holistic recheck): if a prior write crashed mid-append (e.g.
    // OOM-kill -- a real trigger, both containers run under resources.limits.memory: 512Mi), the
    // file can end with a newline-less trailing fragment. Appending directly onto that fragment
    // would glue this entry onto it, producing ONE unparseable line that read() silently skips
    // forever -- permanently destroying this entry and reusing its seq for whatever gets
    // appended next. Separate with a leading '\n' whenever the file already has content that
    // doesn't end in one, so this entry always lands on its own clean, parseable line.
    const prefix = this._needsLeadingNewline() ? '\n' : '';
    fs.appendFileSync(this.filePath, prefix + JSON.stringify(full) + '\n', 'utf8');
    return full;
  }

  /** True when the file exists, is non-empty, and its last byte is not '\n' -- i.e. a prior
   *  write was torn mid-append and left a corrupt trailing fragment. Reads only the last byte
   *  (not the whole file) so this stays cheap on a large evidence log. */
  private _needsLeadingNewline(): boolean {
    let fd: number;
    try {
      fd = fs.openSync(this.filePath, 'r');
    } catch {
      return false; // file doesn't exist yet -- nothing to separate from
    }
    try {
      const stats = fs.fstatSync(fd);
      if (stats.size === 0) return false;
      const buf = Buffer.alloc(1);
      fs.readSync(fd, buf, 0, 1, stats.size - 1);
      return buf[0] !== 10; // 10 === '\n'
    } finally {
      fs.closeSync(fd);
    }
  }

  private _readTail(): { seq: number; prevHash: string } {
    if (!fs.existsSync(this.filePath)) {
      return { seq: 1, prevHash: GENESIS_HASH };
    }
    const content = fs.readFileSync(this.filePath, 'utf8');
    const lines = content.split('\n').filter((l) => l.trim());
    if (lines.length === 0) {
      return { seq: 1, prevHash: GENESIS_HASH };
    }
    // C4 fix: Try lines from most recent to oldest — skip any truncated/corrupt line
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const last: AuditEntry = JSON.parse(lines[i]);
        return { seq: last.seq + 1, prevHash: last.hash };
      } catch {
        console.warn(
          `[SHIELD] JsonlAuditStore: skipping corrupt JSONL line ${i + 1} in _readTail`
        );
      }
    }
    // All lines corrupt — treat as empty
    return { seq: 1, prevHash: GENESIS_HASH };
  }

  /**
   * REM-FIX HIGH: async, not fs.readFileSync -- this is called on every
   * GET /api/v1/mcp-audit-logs poll in apps/gateway; a synchronous read
   * blocks the Node event loop for the gateway's ENTIRE process on every
   * request. A missing file yields nothing (same as before); any other
   * read error (e.g. permission denied) is rethrown, same as before (the
   * prior sync implementation never caught non-ENOENT errors either).
   */
  async *read(range?: AuditRange, stats?: ReadStats): AsyncIterable<AuditEntry> {
    let content: string;
    try {
      content = await fs.promises.readFile(this.filePath, 'utf8');
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') return;
      throw err;
    }
    const rawLines = content.split('\n');
    for (let index = 0; index < rawLines.length; index++) {
      const line = rawLines[index];
      if (!line.trim()) continue;
      let entry: AuditEntry;
      try {
        // H1 / C4 fix: wrap JSON.parse to skip malformed lines gracefully
        entry = JSON.parse(line) as AuditEntry;
      } catch {
        this._reportCorruptLineOnce(index + 1, line);
        // REM-FIX CRITICAL (post-close holistic recheck): surface the skip directly to the
        // caller instead of only logging it, so verifyChain() (and any other caller) can
        // distinguish "no corruption seen" from "a line was skipped, this read is incomplete".
        if (stats) stats.skippedLines++;
        continue;
      }
      if (range?.fromSeq !== undefined && entry.seq < range.fromSeq) continue;
      // F4 fix: continue (not break) so non-monotonic / out-of-order logs are fully scanned
      if (range?.toSeq !== undefined && entry.seq > range.toSeq) continue;
      yield entry;
    }
  }

  /** Distinct corrupt lines already reported by THIS instance, keyed by line number + length. A
   *  read-only consumer polls the whole file every couple of seconds, so a single permanent hole
   *  (e.g. zeros left by an unclean shutdown) would otherwise log hundreds of times an hour and
   *  bury real warnings. Bounded so a pathological file cannot grow it without limit. The skip is
   *  still counted into ReadStats on every read: only the log line is deduplicated. */
  private readonly reportedCorruptLines = new Set<string>();
  private static readonly MAX_REPORTED_CORRUPT_LINES = 1000;

  private _reportCorruptLineOnce(lineNumber: number, line: string): void {
    const fingerprint = `${lineNumber}:${line.length}`;
    if (this.reportedCorruptLines.has(fingerprint)) return;
    if (this.reportedCorruptLines.size < JsonlAuditStore.MAX_REPORTED_CORRUPT_LINES) {
      this.reportedCorruptLines.add(fingerprint);
    }
    const zeroFilled = line.length > 0 && /^\u0000+$/.test(line);
    console.warn(
      `[SHIELD] JsonlAuditStore: skipping malformed JSONL line ${lineNumber} (${line.length} bytes` +
        `${zeroFilled ? ', all NUL: a zero-filled hole, typically left by an unclean shutdown; the entry that was ' +
          'written here is lost' : ''}) in "${this.filePath}". Reported once per process; verifyChain() still flags it.`
    );
  }

  async verifyChain(): Promise<{ valid: boolean; brokenAt?: number; corruptionDetected: boolean }> {
    let prevHash = GENESIS_HASH;
    const stats: ReadStats = { skippedLines: 0 };
    for await (const entry of this.read(undefined, stats)) {
      const { hash, ...entryWithoutHash } = entry;
      const computed = computeEntryHash(
        entryWithoutHash as Omit<AuditEntry, 'hash'>,
        this.hmacKey   // C2 fix: pass hmacKey so HMAC-protected chains are verified correctly
      );
      if (computed !== hash) {
        return { valid: false, brokenAt: entry.seq, corruptionDetected: stats.skippedLines > 0 };
      }
      if (entry.prevHash !== prevHash) {
        return { valid: false, brokenAt: entry.seq, corruptionDetected: stats.skippedLines > 0 };
      }
      prevHash = hash;
    }
    // REM-FIX CRITICAL: `valid: true` here only means the entries actually read chain together
    // correctly -- it does NOT mean the log is complete. `corruptionDetected: true` reports,
    // instead of silently hiding, that at least one unparseable line (e.g. a torn-write
    // fragment) was skipped and is therefore unaccounted for by this verification.
    return { valid: true, corruptionDetected: stats.skippedLines > 0 };
  }
}
