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

describe('single-byte mutation tamper-detection (plan_v1.md Phase 1 accept line)', () => {
  test('every syntax-preserving single-byte mutation of the appended verdict line fails verifyChain()', async () => {
    const store = new JsonlAuditStore(tmpFile);
    await appendVerdict(store, vrd0142Fixture);

    const original = fs.readFileSync(tmpFile, 'utf8');
    const line = original.split('\n').filter((l) => l.trim())[0];
    const indices = stringValueContentIndices(line);
    expect(indices.length).toBeGreaterThan(50); // sanity: the fixture is not trivially short

    for (const i of indices) {
      const mutatedLine = line.slice(0, i) + mutateChar(line[i]) + line.slice(i + 1);
      fs.writeFileSync(tmpFile, mutatedLine + '\n', 'utf8');
      const result = await store.verifyChain();
      expect(result.valid).toBe(false);
    }

    // Restore untampered content and prove the store is valid again.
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
