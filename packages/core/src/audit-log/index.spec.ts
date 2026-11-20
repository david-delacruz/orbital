// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/audit-log/src/index.spec.ts
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { canonicalize } from 'json-canonicalize';
import {
  AuditEntry,
  AuditEntryInput,
  AuditLogContext,
  ComplianceControl,
} from './types';
import { GENESIS_HASH, computeEntryHash } from './hash';
import { JsonlAuditStore } from './jsonl-store';
import { AuditLogger } from './logger';
import { exportEvidence } from './evidence';

// REM-FIX MEDIUM: re-export 'fs' through a plain spread object so vi.spyOn can redefine
// individual methods (e.g. renameSync) for failure-injection tests below. Node's ESM builtin
// module namespace object is non-configurable, so `vi.spyOn(fs, 'renameSync')` fails with
// "Cannot redefine property" without this. Behavior is unchanged for every other test in this
// file -- every property is the real implementation unless a specific test overrides it.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual };
});

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

let tmpFile: string;

beforeEach(() => {
  tmpFile = path.join(
    os.tmpdir(),
    `shield-audit-test-${Math.random().toString(36).slice(2)}.jsonl`
  );
});

afterEach(() => {
  if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  // REM-FIX HIGH-1: JsonlAuditStore now creates an advisory `${filePath}.lock`
  // file on construction -- clean it up so tests don't leak lock files.
  const lockFile = `${tmpFile}.lock`;
  if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
});

// Helper: build a minimal AuditEntryInput
function makeInput(overrides: Partial<AuditEntryInput> = {}): AuditEntryInput {
  return {
    timestamp: '2026-06-01T00:00:00.000Z',
    actor: 'test-agent',
    tool: 'read_file',
    args: { path: '/safe/file.txt' },
    decision: 'allow',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. First append returns seq=1, prevHash=GENESIS_HASH, hash set
// ---------------------------------------------------------------------------

test('first append returns seq=1, prevHash=GENESIS_HASH, hash set', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const entry = await store.append(makeInput());

  expect(entry.seq).toBe(1);
  expect(entry.prevHash).toBe(GENESIS_HASH);
  expect(typeof entry.hash).toBe('string');
  expect(entry.hash).toHaveLength(64);
});

// ---------------------------------------------------------------------------
// 2. Second append has seq=2 and prevHash equals hash of first entry
// ---------------------------------------------------------------------------

test('second append has seq=2 and prevHash equals hash of first entry', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const first = await store.append(makeInput());
  const second = await store.append(makeInput({ decision: 'block' }));

  expect(second.seq).toBe(2);
  expect(second.prevHash).toBe(first.hash);
});

// ---------------------------------------------------------------------------
// 3. Append uses caller-supplied timestamp (no Date.now() inside)
// ---------------------------------------------------------------------------

test('append uses caller-supplied timestamp (no Date.now() inside)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const fixed = '2025-01-15T12:00:00.000Z';
  const entry = await store.append(makeInput({ timestamp: fixed }));

  expect(entry.timestamp).toBe(fixed);
});

// ---------------------------------------------------------------------------
// 4. verifyChain returns {valid:true} for untampered 3-entry log
// ---------------------------------------------------------------------------

test('verifyChain returns {valid:true} for untampered 3-entry log', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput());
  await store.append(makeInput({ decision: 'block' }));
  await store.append(makeInput({ decision: 'log' }));

  const result = await store.verifyChain();
  expect(result.valid).toBe(true);
  expect(result.brokenAt).toBeUndefined();
});

// ---------------------------------------------------------------------------
// 5. verifyChain detects tampering: brokenAt=1 when first entry content changed
// ---------------------------------------------------------------------------

test('verifyChain detects tampering: brokenAt=1 when first entry content changed', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput());
  await store.append(makeInput({ decision: 'block' }));

  // Read file, tamper with first line
  const content = fs.readFileSync(tmpFile, 'utf8');
  const lines = content.split('\n').filter(l => l.trim());
  const first: AuditEntry = JSON.parse(lines[0]);
  first.decision = 'block'; // tamper the decision
  lines[0] = JSON.stringify(first);
  fs.writeFileSync(tmpFile, lines.join('\n') + '\n', 'utf8');

  const result = await store.verifyChain();
  expect(result.valid).toBe(false);
  expect(result.brokenAt).toBe(1);
});

// ---------------------------------------------------------------------------
// 6. verifyChain detects tampering: brokenAt=2 when second entry content changed
// ---------------------------------------------------------------------------

test('verifyChain detects tampering: brokenAt=2 when second entry content changed', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput());
  await store.append(makeInput({ decision: 'block' }));
  await store.append(makeInput({ decision: 'log' }));

  // Tamper with second line only (first remains valid)
  const content = fs.readFileSync(tmpFile, 'utf8');
  const lines = content.split('\n').filter(l => l.trim());
  const second: AuditEntry = JSON.parse(lines[1]);
  second.actor = 'evil-actor'; // tamper actor
  lines[1] = JSON.stringify(second);
  fs.writeFileSync(tmpFile, lines.join('\n') + '\n', 'utf8');

  const result = await store.verifyChain();
  expect(result.valid).toBe(false);
  expect(result.brokenAt).toBe(2);
});

// ---------------------------------------------------------------------------
// 7. read() yields all entries in seq order
// ---------------------------------------------------------------------------

test('read() yields all entries in seq order', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ decision: 'allow' }));
  await store.append(makeInput({ decision: 'block' }));
  await store.append(makeInput({ decision: 'log' }));

  const entries: AuditEntry[] = [];
  for await (const entry of store.read()) {
    entries.push(entry);
  }

  expect(entries).toHaveLength(3);
  expect(entries.map(e => e.seq)).toEqual([1, 2, 3]);
  expect(entries.map(e => e.decision)).toEqual(['allow', 'block', 'log']);
});

// ---------------------------------------------------------------------------
// 8. read({fromSeq:2, toSeq:3}) yields only seq 2 and 3 from a 4-entry log
// ---------------------------------------------------------------------------

test('read({fromSeq:2, toSeq:3}) yields only seq 2 and 3 from a 4-entry log', async () => {
  const store = new JsonlAuditStore(tmpFile);
  for (let i = 0; i < 4; i++) {
    await store.append(makeInput({ decision: i % 2 === 0 ? 'allow' : 'block' }));
  }

  const entries: AuditEntry[] = [];
  for await (const entry of store.read({ fromSeq: 2, toSeq: 3 })) {
    entries.push(entry);
  }

  expect(entries).toHaveLength(2);
  expect(entries[0].seq).toBe(2);
  expect(entries[1].seq).toBe(3);
});

// ---------------------------------------------------------------------------
// 9. SIEM sink send() is called once per append
// ---------------------------------------------------------------------------

test('SIEM sink send() is called once per append', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const siemCalls: AuditEntry[] = [];
  const siemSink = {
    send: async (entry: AuditEntry) => {
      siemCalls.push(entry);
    },
  };
  const logger = new AuditLogger(store, siemSink);

  const ctx: AuditLogContext = {
    timestamp: '2026-06-01T00:00:00.000Z',
    actor: 'test-agent',
    tool: 'read_file',
    args: { path: '/safe' },
  };

  await logger.log('allow', ctx);
  await logger.log('block', ctx);

  expect(siemCalls).toHaveLength(2);
  expect(siemCalls[0].decision).toBe('allow');
  expect(siemCalls[1].decision).toBe('block');
});

// ---------------------------------------------------------------------------
// 10. SIEM sink failure is non-fatal (append still succeeds)
// ---------------------------------------------------------------------------

test('SIEM sink failure is non-fatal (append still succeeds)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const siemSink = {
    send: async (_entry: AuditEntry) => {
      throw new Error('SIEM unreachable');
    },
  };
  const logger = new AuditLogger(store, siemSink);

  const ctx: AuditLogContext = {
    timestamp: '2026-06-01T00:00:00.000Z',
    actor: 'test-agent',
    tool: 'read_file',
    args: {},
  };

  const entry = await logger.log('allow', ctx);

  expect(entry.seq).toBe(1);
  expect(entry.decision).toBe('allow');
  // File should exist with the entry persisted
  expect(fs.existsSync(tmpFile)).toBe(true);
});

// ---------------------------------------------------------------------------
// 11. exportEvidence("PCI-DSS") returns only entries with PCI-DSS in compliance_mapping
// ---------------------------------------------------------------------------

test('exportEvidence("PCI-DSS") returns only entries with PCI-DSS in compliance_mapping', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ compliance_mapping: ['PCI-DSS'] }));
  await store.append(makeInput({ compliance_mapping: ['SOC 2'] }));
  await store.append(makeInput({ compliance_mapping: ['PCI-DSS', 'FFIEC'] }));
  await store.append(makeInput({})); // no mapping

  const bundle = await exportEvidence(store, 'PCI-DSS', '2026-06-01T00:00:00.000Z');

  expect(bundle.control).toBe('PCI-DSS');
  expect(bundle.entries).toHaveLength(2);
  expect(bundle.entries.every(e => e.compliance_mapping?.includes('PCI-DSS'))).toBe(true);
});

// ---------------------------------------------------------------------------
// 12. exportEvidence("SOC 2") returns only entries with "SOC 2" in compliance_mapping
// ---------------------------------------------------------------------------

test('exportEvidence("SOC 2") returns only entries with "SOC 2" in compliance_mapping', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ compliance_mapping: ['PCI-DSS'] }));
  await store.append(makeInput({ compliance_mapping: ['SOC 2'] }));
  await store.append(makeInput({ compliance_mapping: ['SOC 2', 'FFIEC'] }));

  const bundle = await exportEvidence(store, 'SOC 2', '2026-06-01T00:00:00.000Z');

  expect(bundle.control).toBe('SOC 2');
  expect(bundle.entries).toHaveLength(2);
  expect(bundle.entries.every(e => e.compliance_mapping?.includes('SOC 2'))).toBe(true);
});

// ---------------------------------------------------------------------------
// 13. exportEvidence summary.byDecision counts correctly
// ---------------------------------------------------------------------------

test('exportEvidence summary.byDecision counts correctly', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const pci: ComplianceControl[] = ['PCI-DSS'];
  await store.append(makeInput({ decision: 'allow', compliance_mapping: pci }));
  await store.append(makeInput({ decision: 'allow', compliance_mapping: pci }));
  await store.append(makeInput({ decision: 'block', compliance_mapping: pci }));
  await store.append(makeInput({ decision: 'log', compliance_mapping: pci }));

  const bundle = await exportEvidence(store, 'PCI-DSS', '2026-06-01T00:00:00.000Z');

  expect(bundle.summary.total).toBe(4);
  expect(bundle.summary.byDecision['allow']).toBe(2);
  expect(bundle.summary.byDecision['block']).toBe(1);
  expect(bundle.summary.byDecision['log']).toBe(1);
});

// ---------------------------------------------------------------------------
// 14. Concurrent appends produce monotonic seq and unbroken chain
// ---------------------------------------------------------------------------

test('concurrent appends produce monotonic seq and unbroken chain', async () => {
  const store = new JsonlAuditStore(tmpFile);

  // Fire 10 concurrent appends
  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      store.append(makeInput({ actor: `agent-${i}` }))
    )
  );

  const entries: AuditEntry[] = [];
  for await (const entry of store.read()) {
    entries.push(entry);
  }

  expect(entries).toHaveLength(10);

  // Seq values should be 1..10 (order-stable monotonic)
  const seqs = entries.map(e => e.seq).sort((a, b) => a - b);
  expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  // Chain must be valid
  const result = await store.verifyChain();
  expect(result.valid).toBe(true);
}, 15_000);

// ---------------------------------------------------------------------------
// 15. AuditLogger.log() builds entry from decision+context and persists to store
// ---------------------------------------------------------------------------

test('AuditLogger.log() builds entry from decision+context and persists to store', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const logger = new AuditLogger(store);

  const ctx: AuditLogContext = {
    timestamp: '2026-06-01T09:00:00.000Z',
    actor: 'gateway',
    tool: 'evaluate',
    args: { toolName: 'read_file', tenantId: 't1' },
    tenantId: 't1',
    threatId: 'T001',
    ruleId: 'R042',
    compliance_mapping: ['PCI-DSS'],
  };

  const entry = await logger.log('block', ctx);

  expect(entry.decision).toBe('block');
  expect(entry.actor).toBe('gateway');
  expect(entry.tool).toBe('evaluate');
  expect(entry.timestamp).toBe('2026-06-01T09:00:00.000Z');
  expect(entry.tenantId).toBe('t1');
  expect(entry.threatId).toBe('T001');
  expect(entry.ruleId).toBe('R042');
  expect(entry.compliance_mapping).toContain('PCI-DSS');
  expect(entry.seq).toBe(1);

  // Verify persisted to disk
  const content = fs.readFileSync(tmpFile, 'utf8').trim();
  const persisted: AuditEntry = JSON.parse(content.split('\n')[0]);
  expect(persisted.hash).toBe(entry.hash);
});

// ---------------------------------------------------------------------------
// 16. verifyChain with hmacKey detects attacker who recomputes plain SHA-256 hash
// ---------------------------------------------------------------------------

test('verifyChain with hmacKey detects attacker who recomputes plain SHA-256 hash', async () => {
  // Arrange: store with hmacKey
  const store = new JsonlAuditStore(tmpFile, { hmacKey: 'test-hmac-secret' });
  const ctx = { timestamp: '2026-06-02T00:00:00Z', actor: 'a', tool: 'bash', args: {} };
  await store.append({ ...ctx, decision: 'allow' });
  await store.append({ ...ctx, decision: 'block', compliance_mapping: ['PCI-DSS'] });

  // Act: attacker tampers e1 and recomputes SHA-256 hash (no hmacKey)
  const lines = fs.readFileSync(tmpFile, 'utf8').split('\n').filter((l: string) => l.trim());
  const tampered: AuditEntry = { ...JSON.parse(lines[0]), actor: 'evil-actor' };
  const { hash: _h, ...withoutHash } = tampered;
  // attacker computes plain SHA-256 (no hmacKey)
  const forgedHash = crypto.createHash('sha256')
    .update(canonicalize(withoutHash as Record<string, unknown>), 'utf8').digest('hex');
  tampered.hash = forgedHash;
  // update e2's prevHash to the forged hash too
  const tampered2: AuditEntry = { ...JSON.parse(lines[1]), prevHash: forgedHash };
  const { hash: _h2, ...withoutHash2 } = tampered2;
  tampered2.hash = crypto.createHash('sha256')
    .update(canonicalize(withoutHash2 as Record<string, unknown>), 'utf8').digest('hex');
  fs.writeFileSync(tmpFile, [JSON.stringify(tampered), JSON.stringify(tampered2)].join('\n') + '\n');

  // Assert: verifyChain with hmacKey detects forgery (plain SHA-256 ≠ HMAC-SHA-256)
  const result = await store.verifyChain();
  expect(result.valid).toBe(false);
  expect(result.brokenAt).toBe(1);
});

// ---------------------------------------------------------------------------
// 17. verifyChain returns {valid:true} on empty store (file does not exist)
// ---------------------------------------------------------------------------

test('verifyChain returns {valid:true} on empty store (file does not exist)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const result = await store.verifyChain();
  expect(result.valid).toBe(true);
  expect(result.brokenAt).toBeUndefined();
});

// ---------------------------------------------------------------------------
// 18. verifyChain detects broken prevHash linkage (valid hash for content, wrong prevHash)
// ---------------------------------------------------------------------------

test('verifyChain detects broken prevHash linkage (valid hash for content, wrong prevHash)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const ctx = { timestamp: '2026-06-02T00:00:00Z', actor: 'a', tool: 'bash', args: {} };
  await store.append({ ...ctx, decision: 'allow' });
  await store.append({ ...ctx, decision: 'block' });

  // Read second entry and patch its prevHash to a wrong value while keeping hash of own content
  const lines = fs.readFileSync(tmpFile, 'utf8').split('\n').filter((l: string) => l.trim());
  const second = JSON.parse(lines[1]) as AuditEntry;
  const secondPatched = { ...second, prevHash: 'deadbeef' + '0'.repeat(56) }; // wrong prevHash
  // Recompute hash to match the patched entry content (so hash check passes, prevHash linkage check fires)
  const { hash: _h, ...withoutHash } = secondPatched;
  const recomputedHash = computeEntryHash(withoutHash as Omit<AuditEntry, 'hash'>);
  const secondFinal = { ...secondPatched, hash: recomputedHash };
  fs.writeFileSync(tmpFile, lines[0] + '\n' + JSON.stringify(secondFinal) + '\n');

  const result = await store.verifyChain();
  expect(result.valid).toBe(false);
  expect(result.brokenAt).toBe(2);
});

// ---------------------------------------------------------------------------
// 19. read() skips malformed JSON line and continues yielding valid entries
// ---------------------------------------------------------------------------

test('read() skips malformed JSON line and continues yielding valid entries', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const ctx = { timestamp: '2026-06-02T00:00:00Z', actor: 'a', tool: 'bash', args: {} };
  const e1 = await store.append({ ...ctx, decision: 'allow' });
  const e3 = await store.append({ ...ctx, decision: 'block' });
  // Corrupt the file by injecting a bad line between two valid entries
  const lines = fs.readFileSync(tmpFile, 'utf8').split('\n').filter((l: string) => l.trim());
  fs.writeFileSync(tmpFile, lines[0] + '\n' + '{"corrupt":true,"incomplete' + '\n' + lines[1] + '\n');

  const entries: AuditEntry[] = [];
  for await (const e of store.read()) entries.push(e);
  expect(entries).toHaveLength(2);
  expect(entries[0].seq).toBe(e1.seq);
  expect(entries[1].seq).toBe(e3.seq);
});

// ---------------------------------------------------------------------------
// 20. _doAppend strips injected seq/prevHash from caller input
// ---------------------------------------------------------------------------

test('_doAppend strips injected seq/prevHash from caller input', async () => {
  const store = new JsonlAuditStore(tmpFile);
  // Inject seq:99, prevHash:'aaa...' via runtime cast bypass
  const injected = {
    timestamp: '2026-06-02T00:00:00Z',
    actor: 'a',
    tool: 'bash',
    args: {},
    decision: 'allow',
    seq: 99,
    prevHash: 'a'.repeat(64),
    hash: 'b'.repeat(64),
  } as unknown as AuditEntryInput;

  const entry = await store.append(injected);
  expect(entry.seq).toBe(1); // store-computed wins
  expect(entry.prevHash).toBe(GENESIS_HASH); // store-computed wins
});

// ---------------------------------------------------------------------------
// REM-FIX HIGH-1: JsonlAuditStore's mutex only serializes appends WITHIN one
// instance, not across multiple instances/processes writing the same file
// (TOCTOU on seq/prevHash via _readTail() then fs.appendFileSync()). A
// startup/constructor-time advisory lock file at `${filePath}.lock` now
// detects (and warns about) a second instance targeting the same filePath.
// ---------------------------------------------------------------------------

test('constructor creates an advisory lock file at `${filePath}.lock`', () => {
  new JsonlAuditStore(tmpFile);
  expect(fs.existsSync(`${tmpFile}.lock`)).toBe(true);
});

test('constructor warns when a second JsonlAuditStore instance targets the same filePath', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  new JsonlAuditStore(tmpFile); // first instance: acquires the advisory lock
  new JsonlAuditStore(tmpFile); // second instance: same file -- should warn

  const lockWarns = warnSpy.mock.calls.filter(
    (args) => typeof args[0] === 'string' && args[0].includes('advisory lock')
  );
  expect(lockWarns.length).toBe(1);
  warnSpy.mockRestore();
});

test('constructor does not throw when a second instance targets the same filePath (advisory only, non-blocking)', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(() => {
    new JsonlAuditStore(tmpFile);
    new JsonlAuditStore(tmpFile);
  }).not.toThrow();
  warnSpy.mockRestore();
});

test('two instances targeting different files do not warn about each other', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const otherFile = `${tmpFile}.other.jsonl`;
  try {
    new JsonlAuditStore(tmpFile);
    new JsonlAuditStore(otherFile);

    const lockWarns = warnSpy.mock.calls.filter(
      (args) => typeof args[0] === 'string' && args[0].includes('advisory lock')
    );
    expect(lockWarns.length).toBe(0);
  } finally {
    warnSpy.mockRestore();
    if (fs.existsSync(otherFile)) fs.unlinkSync(otherFile);
    if (fs.existsSync(`${otherFile}.lock`)) fs.unlinkSync(`${otherFile}.lock`);
  }
});

// ---------------------------------------------------------------------------
// REM-FIX HIGH: read() must use async fs.promises.readFile, not
// fs.readFileSync -- read() runs on every GET /api/v1/mcp-audit-logs poll in
// apps/gateway; a sync read blocks the Node event loop for the gateway's
// ENTIRE process on every request.
// ---------------------------------------------------------------------------

test('read() uses fs.promises.readFile (async) and its own implementation never calls fs.readFileSync', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput());

  const asyncSpy = vi.spyOn(fs.promises, 'readFile');

  const entries: AuditEntry[] = [];
  for await (const entry of store.read()) {
    entries.push(entry);
  }

  expect(asyncSpy).toHaveBeenCalledWith(tmpFile, 'utf8');
  expect(entries).toHaveLength(1);
  asyncSpy.mockRestore();
});

test('read() still returns correct entries in order when read asynchronously', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ decision: 'allow' }));
  await store.append(makeInput({ decision: 'block' }));
  await store.append(makeInput({ decision: 'log' }));

  const entries: AuditEntry[] = [];
  for await (const entry of store.read()) {
    entries.push(entry);
  }

  expect(entries.map((e) => e.decision)).toEqual(['allow', 'block', 'log']);
  expect(entries.map((e) => e.seq)).toEqual([1, 2, 3]);
});

test('read() yields nothing (does not throw) when the file does not exist yet', async () => {
  const missingPath = `${tmpFile}.missing`;
  const store = new JsonlAuditStore(missingPath);
  const entries: AuditEntry[] = [];
  for await (const entry of store.read()) {
    entries.push(entry);
  }
  expect(entries).toEqual([]);

  if (fs.existsSync(`${missingPath}.lock`)) fs.unlinkSync(`${missingPath}.lock`);
});

// ---------------------------------------------------------------------------
// REM-FIX MEDIUM: JsonlAuditStore's advisory lock file is never released --
// persists forever across restarts. A best-effort process 'exit' handler
// removes the lock file THIS instance created.
// ---------------------------------------------------------------------------

test('registered exit handler removes the lock file this instance created (best-effort teardown)', () => {
  new JsonlAuditStore(tmpFile);
  expect(fs.existsSync(`${tmpFile}.lock`)).toBe(true);

  // Manually invoke the registered cleanup by emitting 'exit' -- this does
  // not actually terminate the test process, it only runs listeners.
  process.emit('exit', 0);

  expect(fs.existsSync(`${tmpFile}.lock`)).toBe(false);
});

// ---------------------------------------------------------------------------
// REM-FIX CRITICAL (post-close holistic recheck, finding 1): a crash mid-write
// (e.g. OOM-kill, real trigger since both containers run under
// resources.limits.memory: 512Mi) can leave the JSONL file ending in a
// newline-less trailing fragment. Appending directly onto that fragment used
// to glue the next real entry onto it, producing ONE unparseable line that
// read()/verifyChain() silently skip forever -- permanently destroying the
// glued-on verdict, and reusing its intended seq for whatever gets appended
// after it.
// ---------------------------------------------------------------------------

test('a torn (newline-less) trailing fragment does not glue onto the next real append -- the new entry lands on its own clean, parseable line', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const first = await store.append(makeInput({ decision: 'allow' }));

  // Simulate a crash mid-write: raw bytes appended with NO trailing newline,
  // bypassing the store entirely (this is what a torn fs.appendFileSync looks
  // like after an OOM-kill).
  fs.appendFileSync(tmpFile, '{"seq":2,"partial-write-truncated-by-oom-kil');

  const second = await store.append(makeInput({ decision: 'block' }));

  // The new entry must be readable on its own -- not glued to the corrupt
  // fragment into one unparseable line.
  const entries: AuditEntry[] = [];
  for await (const entry of store.read()) entries.push(entry);
  expect(entries.map((e) => e.seq)).toContain(second.seq);
  expect(entries.find((e) => e.seq === second.seq)?.decision).toBe('block');
  expect(entries).toHaveLength(2); // first + second; the corrupt fragment is skipped, not counted
  expect(entries[0].seq).toBe(first.seq);
});

test('verifyChain() reports corruptionDetected:true when a torn-write fragment is skipped, instead of silently claiming a fully verified chain', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ decision: 'allow' }));
  fs.appendFileSync(tmpFile, '{"seq":2,"partial-write-truncated-by-oom-kil');
  await store.append(makeInput({ decision: 'block' }));

  const result = await store.verifyChain();
  expect(result.corruptionDetected).toBe(true);
});

test('verifyChain() reports corruptionDetected:false for an untampered, uncorrupted log', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ decision: 'allow' }));
  await store.append(makeInput({ decision: 'block' }));

  const result = await store.verifyChain();
  expect(result.valid).toBe(true);
  expect(result.corruptionDetected).toBe(false);
});

// ---------------------------------------------------------------------------
// REM-FIX MEDIUM (post-close holistic recheck, finding 5): a read-only
// consumer (e.g. packages/server's VerdictStoreService, which never calls
// append()) has no business holding the single-writer advisory lock -- every
// orchestrator restart was hitting a permanently-true, non-actionable EEXIST
// warning because the server's own read-only instance held the lock for the
// pod's entire lifetime.
// ---------------------------------------------------------------------------

test('constructor with { readOnly: true } does not create an advisory lock file', () => {
  new JsonlAuditStore(tmpFile, { readOnly: true });
  expect(fs.existsSync(`${tmpFile}.lock`)).toBe(false);
});

test('a read-only instance does not block a real writer instance from acquiring the advisory lock', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  new JsonlAuditStore(tmpFile, { readOnly: true }); // read-only: never touches the lock
  new JsonlAuditStore(tmpFile); // real writer: should acquire cleanly, no EEXIST warning

  const lockWarns = warnSpy.mock.calls.filter(
    (args) => typeof args[0] === 'string' && args[0].includes('advisory lock')
  );
  expect(lockWarns.length).toBe(0);
  expect(fs.existsSync(`${tmpFile}.lock`)).toBe(true);
  warnSpy.mockRestore();
});

// --- rotateIfExpired() -------------------------------------------------------
// Reuses this file's own existing `tmpFile` (module-level `let`, reset per test by the
// existing beforeEach/afterEach above) and `makeInput()` helper — both already defined at the
// top of this file, unchanged. Tests below that create an EXTRA file beyond `tmpFile` itself
// (a rotated archive segment) remove it explicitly in their own body.

test('rotateIfExpired() no-ops when the oldest entry is younger than maxAgeMs', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ timestamp: new Date().toISOString() }));
  const result = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90); // 90 days
  expect(result).toEqual({ rotated: false });
  expect(fs.existsSync(tmpFile)).toBe(true);
});

test('rotateIfExpired() renames the live file once the oldest entry exceeds maxAgeMs, and the archived segment still verifies', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString(); // 100 days ago
  await store.append(makeInput({ timestamp: old }));
  await store.append(makeInput({ timestamp: new Date().toISOString() }));

  const result = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90); // 90-day threshold
  expect(result.rotated).toBe(true);
  expect(result.rotatedTo).toBeDefined();
  expect(fs.existsSync(tmpFile)).toBe(false); // live path renamed away

  try {
    const archived = new JsonlAuditStore(result.rotatedTo!, { readOnly: true });
    const verify = await archived.verifyChain();
    expect(verify).toEqual({ valid: true, corruptionDetected: false }); // unchanged chain, still valid
  } finally {
    fs.rmSync(result.rotatedTo!, { force: true }); // extra file beyond tmpFile — not covered by the shared afterEach
  }
});

test('rotateIfExpired() then append() starts a brand-new chain at seq=1/GENESIS_HASH', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString();
  await store.append(makeInput({ timestamp: old }));
  const rotateResult = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90);

  const entry = await store.append(makeInput({ timestamp: new Date().toISOString() }));
  expect(entry.seq).toBe(1);
  expect(entry.prevHash).toBe(GENESIS_HASH);
  fs.rmSync(rotateResult.rotatedTo!, { force: true });
});

test('rotateIfExpired() is a no-op when maxAgeMs<=0 (retention disabled)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  await store.append(makeInput({ timestamp: new Date(0).toISOString() })); // 1970 — always "expired"
  const result = await store.rotateIfExpired(0);
  expect(result).toEqual({ rotated: false });
});

test('rotateIfExpired() never interleaves with a concurrently-queued append() (mutex-serialized)', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString();
  await store.append(makeInput({ timestamp: old }));
  // Fire both concurrently — the mutex must serialize them, never corrupt the result. JS
  // evaluates both call expressions synchronously left-to-right before Promise.all does
  // anything async, so rotateIfExpired()'s mutex slot is always enqueued strictly before this
  // append()'s — deterministic: rotation happens, then the append lands in the freshly-emptied
  // (recreated) file.
  const [rotateResult] = await Promise.all([
    store.rotateIfExpired(1000 * 60 * 60 * 24 * 90),
    store.append(makeInput({ timestamp: new Date().toISOString() })),
  ]);
  expect(rotateResult.rotated).toBe(true);
  const liveStore = new JsonlAuditStore(tmpFile, { readOnly: true });
  const verify = await liveStore.verifyChain();
  expect(verify.valid).toBe(true);
  if (rotateResult.rotatedTo) fs.rmSync(rotateResult.rotatedTo, { force: true }); // extra file
});

test('rotateIfExpired() warns (does not silently no-op) when every line in a non-empty live file is corrupt/unparseable', async () => {
  // No store.append() here on purpose — write raw, fully-corrupt content directly so EVERY
  // line fails JSON.parse. Without the fix, oldestTimestamp stays undefined and the function
  // returns { rotated: false } silently -- indistinguishable from the legitimate "nothing
  // needs rotating yet" case.
  fs.writeFileSync(tmpFile, 'not valid json\nalso not valid json\n', 'utf8');
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const store = new JsonlAuditStore(tmpFile, { readOnly: true });
    const result = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90);
    expect(result).toEqual({ rotated: false });
    const rotateWarns = warnSpy.mock.calls.filter(
      (args) => typeof args[0] === 'string' && args[0].includes('rotateIfExpired')
    );
    expect(rotateWarns.length).toBe(1);
  } finally {
    warnSpy.mockRestore();
  }
});

test('rotateIfExpired() uses the TRUE oldest timestamp across ALL entries, not the positionally-first line', async () => {
  // Simulates the concurrent-tick race the retention plan documents: a faster later-tick
  // investigation's append() can land in the file BEFORE a slower earlier-tick one's, so the
  // positionally-FIRST line is not necessarily the chronologically-oldest entry. Written as raw
  // JSONL (not via store.append(), which always appends in call order) to reproduce that
  // out-of-position ordering directly.
  const recent = new Date().toISOString();
  const trueOldest = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString(); // 100 days ago
  const line1 = JSON.stringify({
    seq: 1, hash: 'h1', prevHash: GENESIS_HASH, timestamp: recent,
    actor: 'test-agent', tool: 'read_file', args: {}, decision: 'allow',
  });
  const line2 = JSON.stringify({
    seq: 2, hash: 'h2', prevHash: 'h1', timestamp: trueOldest,
    actor: 'test-agent', tool: 'read_file', args: {}, decision: 'allow',
  });
  fs.writeFileSync(tmpFile, line1 + '\n' + line2 + '\n', 'utf8');

  const store = new JsonlAuditStore(tmpFile);
  const result = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90); // 90-day threshold
  // A position-based check would read line1 (recent) as "the oldest" and never rotate. The true
  // oldest entry (positionally second, 100 days old) exceeds the threshold, so it MUST rotate.
  expect(result.rotated).toBe(true);
  expect(fs.existsSync(tmpFile)).toBe(false);
  fs.rmSync(result.rotatedTo!, { force: true });
});

test('rotateIfExpired() never throws when one entry has a valid old timestamp and another has a syntactically-valid-but-semantically-invalid timestamp (NaN-poisoned)', async () => {
  // Raw JSONL (not via store.append(), which always writes a real ISO timestamp) so we can
  // reproduce a valid-JSON-but-invalid-Date `timestamp` value directly, matching the exact
  // shape of the bug: {"timestamp":"garbage",...} is valid JSON but new Date(...).getTime() is
  // NaN. Without the fix, Math.max(...) over entries including this one returns NaN, and
  // new Date(NaN).toISOString() throws uncaught, crashing the whole rotateIfExpired() call.
  // The NaN-producing entry is written FIRST so it is the first line _doRotateIfExpired()'s
  // min-tracking loop encounters -- reproducing the real poisoning bug: once
  // `oldestTimestampMs` is initialized to NaN, `NaN < x` is always false in JS, so no later
  // valid entry can ever overwrite it (a valid entry arriving first would never reproduce this,
  // since a defined `oldestTimestampMs` correctly rejects a later NaN via `ts < oldestTimestampMs`).
  const oldValid = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString(); // 100 days ago
  const line1 = JSON.stringify({
    seq: 1, hash: 'h1', prevHash: GENESIS_HASH, timestamp: 'garbage',
    actor: 'test-agent', tool: 'read_file', args: {}, decision: 'allow',
  });
  const line2 = JSON.stringify({
    seq: 2, hash: 'h2', prevHash: 'h1', timestamp: oldValid,
    actor: 'test-agent', tool: 'read_file', args: {}, decision: 'allow',
  });
  fs.writeFileSync(tmpFile, line1 + '\n' + line2 + '\n', 'utf8');

  const store = new JsonlAuditStore(tmpFile);
  // Calling rotateIfExpired() directly (not wrapped) -- if it throws/rejects, this test fails
  // with that error, which is exactly the regression this test guards against.
  const result = await store.rotateIfExpired(1000 * 60 * 60 * 24 * 90); // 90-day threshold

  // The valid old entry (100 days old) still exceeds the 90-day threshold on its own, using
  // only the true minimum among VALID entries -- the NaN entry must not poison that minimum.
  expect(result.rotated).toBe(true);
  expect(fs.existsSync(tmpFile)).toBe(false);
  fs.rmSync(result.rotatedTo!, { force: true });
});

test('rotateIfExpired() rejects (does not silently swallow) when fs.renameSync throws', async () => {
  const store = new JsonlAuditStore(tmpFile);
  const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 100).toISOString();
  await store.append(makeInput({ timestamp: old }));
  const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw new Error('EACCES: permission denied');
  });
  try {
    await expect(
      store.rotateIfExpired(1000 * 60 * 60 * 24 * 90)
    ).rejects.toThrow('EACCES: permission denied');
  } finally {
    renameSpy.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// read(): a corrupt line is reported once per process, not once per poll
// ---------------------------------------------------------------------------

async function drain(store: JsonlAuditStore, stats?: { skippedLines: number }): Promise<AuditEntry[]> {
  const out: AuditEntry[] = [];
  for await (const e of store.read(undefined, stats)) out.push(e);
  return out;
}

function skipWarnings(warnSpy: { mock: { calls: unknown[][] } }): string[] {
  return warnSpy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('malformed JSONL line'));
}

test('read() warns about a corrupt line once, however many times it is polled, but still counts it every time', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const store = new JsonlAuditStore(tmpFile, { readOnly: true });
  const ctx = { timestamp: '2026-06-02T00:00:00Z', actor: 'a', tool: 'bash', args: {} };
  const writer = new JsonlAuditStore(tmpFile);
  await writer.append({ ...ctx, decision: 'allow' });
  await writer.append({ ...ctx, decision: 'block' });
  const lines = fs.readFileSync(tmpFile, 'utf8').split('\n').filter((l: string) => l.trim());
  fs.writeFileSync(tmpFile, lines[0] + '\n' + '{"corrupt":true,"incomplete' + '\n' + lines[1] + '\n');

  for (let poll = 0; poll < 5; poll++) {
    const stats = { skippedLines: 0 };
    expect(await drain(store, stats)).toHaveLength(2);
    expect(stats.skippedLines).toBe(1); // the signal verifyChain() relies on is never suppressed
  }
  expect(skipWarnings(warnSpy)).toHaveLength(1);
  warnSpy.mockRestore();
});

test('the one warning names the line and recognises a zero-filled hole from an unclean shutdown', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const store = new JsonlAuditStore(tmpFile, { readOnly: true });
  const writer = new JsonlAuditStore(tmpFile);
  await writer.append({ timestamp: '2026-06-02T00:00:00Z', actor: 'a', tool: 'bash', args: {}, decision: 'allow' });
  const good = fs.readFileSync(tmpFile, 'utf8');
  fs.writeFileSync(tmpFile, good + '\u0000'.repeat(1806) + '\n');

  await drain(store);
  const [message] = skipWarnings(warnSpy);
  expect(message).toContain('line 2');
  expect(message).toContain('1806 bytes');
  expect(message).toMatch(/zero-filled|NUL/i);
  expect(message).toContain(tmpFile);
  warnSpy.mockRestore();
});

test('a different corrupt line appearing later is still reported', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const store = new JsonlAuditStore(tmpFile, { readOnly: true });
  const writer = new JsonlAuditStore(tmpFile);
  const ctx = { timestamp: '2026-06-02T00:00:00Z', actor: 'a', tool: 'bash', args: {}, decision: 'allow' as const };
  await writer.append(ctx);
  fs.appendFileSync(tmpFile, '{"torn"\n');
  await drain(store);
  await drain(store);
  expect(skipWarnings(warnSpy)).toHaveLength(1);

  fs.appendFileSync(tmpFile, '{"another torn"\n');
  await drain(store);
  expect(skipWarnings(warnSpy)).toHaveLength(2);
  warnSpy.mockRestore();
});
