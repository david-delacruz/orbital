import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { beforeEach, afterEach, describe, test, expect } from 'vitest';
import { JsonlAuditStore } from '../audit-log/jsonl-store.js';
import { exportEvidence } from '../audit-log/evidence.js';
import { appendVerdict, parseVerdictFromEntry } from './verdict-log.js';
import { vrd0142Fixture } from './__fixtures__/vrd-0142.js';
import { VerdictSchema, type Verdict } from './verdict.js';

let tmpFile: string;

beforeEach(() => {
  tmpFile = path.join(os.tmpdir(), `orbital-verdict-log-test-${Math.random().toString(36).slice(2)}.jsonl`);
});

afterEach(() => {
  if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  if (fs.existsSync(`${tmpFile}.lock`)) fs.unlinkSync(`${tmpFile}.lock`);
});

function minimalVerdict(): Verdict {
  return {
    id: 'VRD-0001', severity: 'LOW', confidence: 0.5, confidenceRationale: 'r',
    status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 't', whatHappened: 'w',
    timeline: [], evidence: [], checked: [],
    recommendation: { action: 'a', suggestedManifests: [], blastRadius: 'b', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [],
  };
}

describe('appendVerdict / parseVerdictFromEntry', () => {
  test('appendVerdict validates the candidate and writes it through JsonlAuditStore', async () => {
    const store = new JsonlAuditStore(tmpFile);
    const entry = await appendVerdict(store, minimalVerdict());
    expect(entry.seq).toBe(1);
    expect(entry.tool).toBe('verdict.append');
    expect(entry.decision).toBe('log');
    expect(entry.compliance_mapping).toEqual(['SOC 2']);
  });

  test('appendVerdict throws ZodError before writing when the candidate is invalid', async () => {
    const store = new JsonlAuditStore(tmpFile);
    await expect(appendVerdict(store, { ...minimalVerdict(), confidence: 2 })).rejects.toThrow();
    const entries: unknown[] = [];
    for await (const e of store.read()) entries.push(e);
    expect(entries).toHaveLength(0);
  });

  test('parseVerdictFromEntry recovers the original verdict from an appended entry', async () => {
    const store = new JsonlAuditStore(tmpFile);
    const verdict = minimalVerdict();
    const entry = await appendVerdict(store, verdict);
    expect(parseVerdictFromEntry(entry)).toEqual(verdict);
  });

  test('parseVerdictFromEntry throws for a non-verdict entry', () => {
    const notAVerdictEntry = {
      seq: 1, hash: 'h', prevHash: 'p', timestamp: 't', actor: 'a', tool: 'read_pod_logs',
      args: {}, decision: 'allow' as const,
    };
    expect(() => parseVerdictFromEntry(notAVerdictEntry)).toThrow();
  });
});

/**
 * Returns every index in `line` (a single serialized AuditEntry JSON
 * line) that falls strictly inside a JSON string value's content --
 * i.e. not the delimiting quotes and not any structural character
 * ({ } [ ] : ,). Mutating any index in this set is guaranteed to keep
 * the line syntactically parseable JSON (JSON string content accepts
 * any character except an unescaped `"` or `\`), so tamper-detection
 * can be exercised without the mutation being accidentally absorbed by
 * JsonlAuditStore.read()'s corrupt-line-skip behavior.
 *
 * NOTE: this deliberately does NOT cover digit characters belonging to
 * unquoted JSON numeric literals (e.g. `"confidence":0.86`,
 * `"durationSeconds":41`) -- those live outside any string and are
 * covered separately by numericLiteralDigitIndices()/
 * partitionNumericLiteralIndices() below, since whether mutating one is
 * syntax-preserving depends on JSON's leading-zero rule and must be
 * checked empirically rather than assumed.
 */
function stringValueContentIndices(line: string): number[] {
  const indices: number[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      } else {
        indices.push(i);
      }
    } else if (ch === '"') {
      inString = true;
    }
  }
  return indices;
}

function mutateChar(ch: string): string {
  if (ch >= '0' && ch <= '9') return ch === '0' ? '1' : '0';
  if (ch >= 'a' && ch <= 'z') return ch === 'a' ? 'b' : 'a';
  if (ch >= 'A' && ch <= 'Z') return ch === 'A' ? 'B' : 'A';
  return ch === '_' ? '-' : '_';
}

/**
 * Returns every index in `line` that is a digit character (0-9) lying
 * OUTSIDE any JSON string -- i.e. part of an unquoted JSON numeric
 * literal token, such as `"confidence":0.86`,
 * `"investigationTrace":{"durationSeconds":41,"costEur":0.31,...}`, or
 * `evidence[].rawFields.dstPort:443`. These are candidates only:
 * whether mutating one keeps the line syntactically valid JSON is NOT
 * guaranteed here (see partitionNumericLiteralIndices).
 */
function numericLiteralDigitIndices(line: string): number[] {
  const indices: number[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch >= '0' && ch <= '9') {
      indices.push(i);
    }
  }
  return indices;
}

/**
 * Splits candidate numeric-literal digit indices into two buckets by
 * actually mutating and re-parsing the line, rather than by hand-reasoning
 * about JSON's grammar:
 *
 * - `syntaxPreserving`: mutating this digit (via mutateChar) still yields
 *   valid JSON (e.g. any digit inside a fractional part, or a lone "0"
 *   integer part, or a non-leading digit of a multi-digit integer).
 * - `structural`: mutating this digit breaks JSON syntax -- specifically,
 *   mutateChar() turns any non-zero digit into '0', so mutating the
 *   LEADING digit of a multi-digit integer part (e.g. the "4" in
 *   `durationSeconds:41` or the first "4" in `rawFields.dstPort:443`)
 *   produces an invalid leading-zero token ("01", "043"). This is the
 *   SAME already-documented JSON-syntax-breaking-mutation gap as the
 *   brace-corruption case below (docs/decisions/0001-runtime-and-reuse.md
 *   §12), triggered a different way -- routed to the KNOWN GAP bucket,
 *   not force-included in the must-fail exhaustive set.
 */
function partitionNumericLiteralIndices(
  line: string,
  indices: number[]
): { syntaxPreserving: number[]; structural: number[] } {
  const syntaxPreserving: number[] = [];
  const structural: number[] = [];
  for (const i of indices) {
    const mutatedLine = line.slice(0, i) + mutateChar(line[i]) + line.slice(i + 1);
    try {
      JSON.parse(mutatedLine);
      syntaxPreserving.push(i);
    } catch {
      structural.push(i);
    }
  }
  return { syntaxPreserving, structural };
}

describe('single-byte mutation tamper-detection (plan_v1.md Phase 1 accept line)', () => {
  // REM-FIX (deferred item, investigated): this test is genuinely expensive, not merely
  // slow-by-accident -- for the VRD-0142 fixture it runs ~3,300 real iterations (measured via
  // instrumentation: 3312 for this fixture), each doing a synchronous fs.writeFileSync PLUS an
  // await store.verifyChain() (an async fs.promises.readFile + a real HMAC hash computation per
  // read line). Measured wall time on an idle dev machine across repeated runs: 0.8s-2.4s (already
  // ~3x variance from run to run). Under real CI/load, that variance compounds further, which is
  // exactly why this test was observed flaky against vitest's DEFAULT 5000ms timeout (no margin
  // was ever declared -- 5000ms was just vitest's global default, not a value anyone chose for
  // this specific cost profile).
  //
  // Reproduced and root-caused: forcing a too-tight timeout (`--testTimeout=500`) on this file
  // doesn't just fail THIS test -- it also corrupts the NEXT test in file order ("KNOWN GAP:
  // ...leading-zero...", normally 100% reliable in isolation, see below). Vitest does not
  // actually abort a timed-out test's in-flight async work; this test's loop keeps running
  // detached in the background past the declared timeout, racing the next test's `beforeEach`/
  // `afterEach` (which read/write the shared module-level `tmpFile` variable) and producing a
  // real, previously-unexplained `expect(result.valid).toBe(true)` mismatch (got `false`) in
  // that companion test. So this test's own timeout margin is the root cause of BOTH previously
  // reported symptoms, not two unrelated bugs.
  //
  // First attempted margin (15s) still wasn't enough: under the project's own full verification
  // command (`pnpm test`, which runs all 6 workspace packages' `vitest run` concurrently -- real
  // multi-package CPU contention, not a hypothetical) this test was independently measured taking
  // 15.1s, barely exceeding a 15000ms budget and reproducing the exact flake this item reports.
  // That single re-measurement under realistic contention is far more informative than more
  // idle-machine runs would be, so the margin is set well above it rather than just nudged over
  // it. Chosen fix (over reducing the mutation space via sampling, which would weaken the "every
  // syntax-preserving mutation" guarantee this test's own name promises, or `test.concurrent`,
  // which parallelizes separate tests rather than a single test's internal loop): keep the
  // exhaustive iteration, give this specific test an explicit, generous timeout (60s -- ~4x the
  // 15.1s worst-case measured under real `pnpm test` contention) so it reliably finishes within
  // its own budget even under full-workspace load, which also removes the background-overrun
  // condition that was corrupting the next test.
  test('every syntax-preserving single-byte mutation of the appended verdict line fails verifyChain() (string-content bytes and numeric-literal digits)', async () => {
    const store = new JsonlAuditStore(tmpFile);
    await appendVerdict(store, vrd0142Fixture);

    const original = fs.readFileSync(tmpFile, 'utf8');
    const line = original.split('\n').filter((l) => l.trim())[0];

    const stringIndices = stringValueContentIndices(line);
    expect(stringIndices.length).toBeGreaterThan(50); // sanity: the fixture is not trivially short

    const { syntaxPreserving: numericIndices, structural: structuralNumericIndices } =
      partitionNumericLiteralIndices(line, numericLiteralDigitIndices(line));
    // Sanity: the fixture's numeric literals (confidence: 0.86, durationSeconds: 41,
    // costEur: 0.31, evidence[].rawFields.dstPort: 443) actually produce both
    // syntax-preserving digit mutations (e.g. fractional-part digits, or a lone
    // leading "0") and syntax-breaking ones (leading digit of a multi-digit
    // integer) -- proving this test exercises both buckets, not just one.
    expect(numericIndices.length).toBeGreaterThan(0);
    expect(structuralNumericIndices.length).toBeGreaterThan(0);

    const indices = [...stringIndices, ...numericIndices];

    for (const i of indices) {
      const mutatedLine = line.slice(0, i) + mutateChar(line[i]) + line.slice(i + 1);
      fs.writeFileSync(tmpFile, mutatedLine + '\n', 'utf8');
      const result = await store.verifyChain();
      expect(result.valid).toBe(false);
    }

    // Restore untampered content and prove the store is valid again.
    fs.writeFileSync(tmpFile, original, 'utf8');
    expect((await store.verifyChain()).valid).toBe(true);
  }, 60000);

  test('KNOWN GAP: a structural-JSON-breaking single-byte mutation of a numeric literal (leading-zero) is also skipped by read(), not flagged as invalid', async () => {
    const store = new JsonlAuditStore(tmpFile);
    await appendVerdict(store, vrd0142Fixture);

    const original = fs.readFileSync(tmpFile, 'utf8');
    const line = original.split('\n').filter((l) => l.trim())[0];
    const { structural } = partitionNumericLiteralIndices(line, numericLiteralDigitIndices(line));
    expect(structural.length).toBeGreaterThan(0); // sanity: leading digits of multi-digit ints exist in this fixture

    for (const i of structural) {
      const mutatedLine = line.slice(0, i) + mutateChar(line[i]) + line.slice(i + 1);
      fs.writeFileSync(tmpFile, mutatedLine + '\n', 'utf8');
      const result = await store.verifyChain();
      // Same documented gap as the brace-corruption case below
      // (docs/decisions/0001-runtime-and-reuse.md §12): a JSON-syntax-breaking
      // mutation is silently skipped by read(), so a single-entry log vacuously
      // reports valid, whether the break comes from a corrupted structural
      // delimiter or an invalid leading-zero numeric token.
      expect(result.valid).toBe(true);
    }

    fs.writeFileSync(tmpFile, original, 'utf8');
    expect((await store.verifyChain()).valid).toBe(true);
  });

  test('KNOWN GAP: a structural-JSON-breaking single-byte mutation is skipped by read(), not flagged as invalid', async () => {
    const store = new JsonlAuditStore(tmpFile);
    await appendVerdict(store, vrd0142Fixture);

    const original = fs.readFileSync(tmpFile, 'utf8');
    const line = original.split('\n').filter((l) => l.trim())[0];
    // Corrupt the JSON object's opening brace -- always the first character.
    const corrupted = 'X' + line.slice(1);
    fs.writeFileSync(tmpFile, corrupted + '\n', 'utf8');

    const result = await store.verifyChain();
    // Documents current JsonlAuditStore behavior (packages/core/src/audit-log/jsonl-store.ts,
    // read()'s try/catch around JSON.parse): an unparseable line is silently skipped, a
    // Phase 0 resilience feature for live log tailing. For a single-entry log, this makes
    // verifyChain() report {valid: true} vacuously rather than {valid: false}. This is a
    // documented, currently-accepted gap -- audit-log/jsonl-store.ts is out of scope to
    // modify in Phase 1. See docs/plans/2026-09-09-plan-phase-1-verdict-model-evidence-chain-plan.md,
    // "Plan-vs-Code Gaps", and the addendum in docs/decisions/0001-runtime-and-reuse.md.
    // If a future phase changes this behavior, this assertion is EXPECTED to start failing
    // -- update it deliberately rather than deleting it silently.
    expect(result.valid).toBe(true);
  });
});

describe('fixture verdict round-trip: schema -> log -> export -> schema', () => {
  test('VRD-0142 fixture survives parse -> append -> exportEvidence -> parse unchanged', async () => {
    const store = new JsonlAuditStore(tmpFile);
    const parsed = VerdictSchema.parse(vrd0142Fixture);
    await appendVerdict(store, parsed);

    const bundle = await exportEvidence(store, 'SOC 2', '2026-09-09T15:00:00.000Z');
    expect(bundle.entries).toHaveLength(1);

    const roundTripped = parseVerdictFromEntry(bundle.entries[0]);
    expect(roundTripped).toEqual(parsed);
  });

  test('a non-verdict entry with a different compliance control is excluded from the SOC 2 bundle', async () => {
    const store = new JsonlAuditStore(tmpFile);
    await appendVerdict(store, vrd0142Fixture);
    await store.append({
      timestamp: '2026-09-09T15:01:00.000Z', actor: 'gateway', tool: 'read_pod_logs',
      args: {}, decision: 'allow', compliance_mapping: ['PCI-DSS'],
    });

    const bundle = await exportEvidence(store, 'SOC 2', '2026-09-09T15:00:00.000Z');
    expect(bundle.entries).toHaveLength(1);
    expect(bundle.entries[0].tool).toBe('verdict.append');
  });
});
