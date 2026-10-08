import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, test, expect } from 'vitest';
import type { AuditEntry, AuditEntryInput } from '../audit-log/types.js';
import { JsonlAuditStore } from '../audit-log/jsonl-store.js';
import { exportEvidence } from '../audit-log/evidence.js';
import { appendVerdict } from '../verdict/verdict-log.js';
import { vrd0142Fixture } from '../verdict/__fixtures__/vrd-0142.js';
import { kubeDeniedCause } from './failure-causes.js';
import {
  appendTickSummary, parseTickSummaryFromEntry, tickFailedCount, TickSummarySchema, RESOURCE_KEYS, type TickSummary,
} from './tick-summary.js';

function makeStore() {
  const entries: AuditEntry[] = [];
  return {
    entries,
    async append(input: AuditEntryInput): Promise<AuditEntry> {
      const entry: AuditEntry = { ...input, seq: entries.length + 1, hash: `h${entries.length + 1}`, prevHash: 'p' };
      entries.push(entry);
      return entry;
    },
  };
}

function summary(over: Partial<TickSummary> = {}): TickSummary {
  return {
    orbit: 'workloads',
    startedAt: '2026-10-08T10:00:00.000Z',
    finishedAt: '2026-10-08T10:00:20.000Z',
    namespace: 'firstrun-apps',
    kinds: 4, attempted: 3, completed: 1, findings: 0,
    failed: [
      { kind: 'crashloop', reason: 'error', cause: kubeDeniedCause('list_pods') },
      { kind: 'oom', reason: 'timeout', cause: null },
    ],
    kubeApi: 'ok',
    dailyCapReached: false,
    resourcesRead: { pods: 3 },
    ...over,
  };
}

describe('appendTickSummary', () => {
  test('appends one orbital.tick entry with the fixed envelope', async () => {
    const store = makeStore();
    const s = summary();
    await appendTickSummary(store, s);
    expect(store.entries).toHaveLength(1);
    const e = store.entries[0]!;
    expect(e).toMatchObject({
      tool: 'orbital.tick', actor: 'orbital-orchestrator', decision: 'log', timestamp: s.finishedAt,
    });
    // Operational telemetry, not compliance evidence: it must not be mapped to any control.
    expect(e.compliance_mapping ?? []).toEqual([]);
  });

  test('round-trips through parseTickSummaryFromEntry', async () => {
    const store = makeStore();
    const s = summary();
    await appendTickSummary(store, s);
    expect(parseTickSummaryFromEntry(store.entries[0]!)).toEqual(s);
  });

  test('refuses to append a summary carrying free text as the cause', async () => {
    const store = makeStore();
    const bad = summary({ failed: [{ kind: 'k', reason: 'error', cause: 'HTTP-Code: 403 Message: pods is forbidden: User "x"' }] });
    await expect(appendTickSummary(store, bad)).rejects.toThrow();
    expect(store.entries).toHaveLength(0);
  });

  test('stays valid in a real hash-chained store (null and nested values canonicalize)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tick-'));
    try {
      const store = new JsonlAuditStore(path.join(dir, 'e.jsonl'));
      await appendTickSummary(store, summary());
      await appendTickSummary(store, summary({ finishedAt: '2026-10-08T11:00:20.000Z' }));
      expect((await store.verifyChain()).valid).toBe(true);
      const read: AuditEntry[] = [];
      for await (const e of store.read()) read.push(e);
      expect(read).toHaveLength(2);
      expect(parseTickSummaryFromEntry(read[1]!)).toEqual(summary({ finishedAt: '2026-10-08T11:00:20.000Z' }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parseTickSummaryFromEntry', () => {
  const entryOf = (args: Record<string, unknown>, tool = 'orbital.tick'): AuditEntry => ({
    seq: 1, hash: 'h', prevHash: 'p', timestamp: '2026-10-08T10:00:20.000Z',
    actor: 'orbital-orchestrator', tool, args, decision: 'log',
  });

  test('returns undefined for other tools', () => {
    expect(parseTickSummaryFromEntry(entryOf({}, 'verdict.append'))).toBeUndefined();
  });

  test('throws for a cause outside the closed set', () => {
    const args = { ...summary(), failed: [{ kind: 'k', reason: 'error', cause: 'HTTP-Code: 403 Message: pods is forbidden: User "x"' }] };
    expect(() => parseTickSummaryFromEntry(entryOf(args))).toThrow();
  });

  test('throws for an unknown extra key (strict)', () => {
    expect(() => parseTickSummaryFromEntry(entryOf({ ...summary(), extra: 'x' }))).toThrow();
  });

  test('throws for a kind that is not a plain slug', () => {
    const args = { ...summary(), failed: [{ kind: 'Bad Kind', reason: 'error', cause: null }] };
    expect(() => parseTickSummaryFromEntry(entryOf(args))).toThrow();
  });

  test('throws for an invalid namespace', () => {
    expect(() => parseTickSummaryFromEntry(entryOf({ ...summary(), namespace: 'Bad NS' }))).toThrow();
  });

  test('partial resourcesRead is valid; an unknown resource key is not', () => {
    expect(() => TickSummarySchema.parse(summary({ resourcesRead: { pods: 3 } }))).not.toThrow();
    expect(() => TickSummarySchema.parse({ ...summary(), resourcesRead: { secrets: 1 } })).toThrow();
  });

  test('RESOURCE_KEYS lists the nine readable resources', () => {
    expect([...RESOURCE_KEYS]).toEqual([
      'pods', 'deployments', 'events', 'rolebindings', 'clusterrolebindings',
      'roles', 'clusterroles', 'networkpolicies', 'services',
    ]);
  });
});

describe('tick entries and compliance exports', () => {
  test('a verdict, tick, verdict log exports only the two verdicts for SOC 2', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-tick-export-'));
    try {
      const store = new JsonlAuditStore(path.join(dir, 'e.jsonl'));
      await appendVerdict(store, vrd0142Fixture);
      await appendTickSummary(store, summary());
      await appendVerdict(store, { ...vrd0142Fixture, id: 'VRD-0143' });
      const bundle = await exportEvidence(store, 'SOC 2', '2026-10-08T12:00:00.000Z');
      expect(bundle.entries.map((e) => e.tool)).toEqual(['verdict.append', 'verdict.append']);
      expect(bundle.summary.total).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ADR 0011 D9: one aggregated tick per orbit run when more than one namespace is watched.
describe('aggregated multi-namespace ticks', () => {
  const { namespace: _legacyNamespace, ...base } = summary();
  const multi = (over: Record<string, unknown> = {}) => ({
    ...base,
    kinds: 40, attempted: 40, completed: 31, findings: 2,
    failed: [{ kind: 'crashloop', reason: 'error', cause: kubeDeniedCause('list_pods') }],
    failedCount: 9,
    scope: { mode: 'all', total: 12, visited: 10, billed: 6, deferred: 2 },
    ...over,
  });
  const entryOf = (args: Record<string, unknown>): AuditEntry => ({
    seq: 1, hash: 'h', prevHash: 'p', timestamp: '2026-10-08T10:00:20.000Z',
    actor: 'orbital-orchestrator', tool: 'orbital.tick', args, decision: 'log',
  });

  test('parses without a namespace, with scope counts and failedCount', () => {
    const parsed = parseTickSummaryFromEntry(entryOf(multi()))!;
    expect(parsed.namespace).toBeUndefined();
    expect(parsed.scope).toEqual({ mode: 'all', total: 12, visited: 10, billed: 6, deferred: 2 });
    expect(tickFailedCount(parsed)).toBe(9);
  });

  test('a legacy single-namespace tick still parses and counts failed by the list length', () => {
    const parsed = parseTickSummaryFromEntry(entryOf({ ...summary() }))!;
    expect(parsed.namespace).toBe('firstrun-apps');
    expect(parsed.scope).toBeUndefined();
    expect(tickFailedCount(parsed)).toBe(2);
  });

  test('stays strict: scope takes only small integers and a mode enum, no free text or extra keys', () => {
    expect(() => parseTickSummaryFromEntry(entryOf(multi({ scope: { mode: 'single', total: 1, visited: 1, billed: 1, deferred: 0 } })))).toThrow();
    expect(() => parseTickSummaryFromEntry(entryOf(multi({ scope: { mode: 'all', total: 1, visited: 1, billed: 1, deferred: 0, note: 'x' } })))).toThrow();
    expect(() => parseTickSummaryFromEntry(entryOf(multi({ scope: { mode: 'all', total: -1, visited: 0, billed: 0, deferred: 0 } })))).toThrow();
    expect(() => parseTickSummaryFromEntry(entryOf(multi({ failedCount: 'many' })))).toThrow();
    expect(() => parseTickSummaryFromEntry(entryOf(multi({ namespace: 'Bad NS' })))).toThrow();
  });

  test('budgetHalted (ADR 0011 D-budget-deferral) is an optional strict literal true on scope; old scopes still parse', () => {
    const halted = { mode: 'all', total: 12, visited: 3, billed: 3, deferred: 9, budgetHalted: true };
    expect(parseTickSummaryFromEntry(entryOf(multi({ scope: halted })))!.scope).toEqual(halted);
    expect(parseTickSummaryFromEntry(entryOf(multi()))!.scope).not.toHaveProperty('budgetHalted');
    expect(() => parseTickSummaryFromEntry(entryOf(multi({ scope: { ...halted, budgetHalted: false } })))).toThrow();
    expect(() => parseTickSummaryFromEntry(entryOf(multi({ scope: { ...halted, budgetHalted: 'yes' } })))).toThrow();
  });

  test('a budgetHalted tick chains in a real hash-chained store', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tick-halted-'));
    try {
      const store = new JsonlAuditStore(path.join(dir, 'e.jsonl'));
      await appendTickSummary(store, summary());
      await appendTickSummary(store, TickSummarySchema.parse(multi({ scope: { mode: 'all', total: 12, visited: 3, billed: 3, deferred: 9, budgetHalted: true } })));
      expect((await store.verifyChain()).valid).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('counts above the single-namespace bound are valid (kinds x namespaces)', () => {
    expect(() => TickSummarySchema.parse(multi({ kinds: 400, attempted: 400, completed: 400, failed: [], failedCount: 0 }))).not.toThrow();
  });

  test('chains in a real hash-chained store next to a legacy tick', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tick-multi-'));
    try {
      const store = new JsonlAuditStore(path.join(dir, 'e.jsonl'));
      await appendTickSummary(store, summary());
      await appendTickSummary(store, TickSummarySchema.parse(multi()));
      expect((await store.verifyChain()).valid).toBe(true);
      const read: AuditEntry[] = [];
      for await (const e of store.read()) read.push(e);
      expect(parseTickSummaryFromEntry(read[1]!)).toEqual(TickSummarySchema.parse(multi()));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('TickSummary cluster dimension (ADR 0013)', () => {
  test('a tick without cluster parses and stays byte-identical (no cluster key is added)', () => {
    const parsed = TickSummarySchema.parse(summary());
    expect('cluster' in parsed).toBe(false);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(TickSummarySchema.parse(JSON.parse(JSON.stringify(summary())))));
  });

  test('accepts a valid cluster id and survives an append/parse round trip', async () => {
    const store = makeStore();
    await appendTickSummary(store, summary({ cluster: 'thaamiru' }));
    expect(parseTickSummaryFromEntry(store.entries[0]!)).toEqual(summary({ cluster: 'thaamiru' }));
  });

  test.each(['Bad Name', '', 'a_b', 'x'.repeat(33)])('rejects the cluster id %j', (cluster) => {
    expect(TickSummarySchema.safeParse({ ...summary(), cluster }).success).toBe(false);
  });

  test('stays strict: an unknown key is still rejected', () => {
    expect(TickSummarySchema.safeParse({ ...summary(), clusterName: 'x' }).success).toBe(false);
  });
});
