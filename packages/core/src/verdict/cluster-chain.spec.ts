import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { JsonlAuditStore } from '../audit-log/jsonl-store.js';
import { appendTickSummary, parseTickSummaryFromEntry, type TickSummary } from '../status/tick-summary.js';
import { clusterOf } from './cluster.js';
import { clusterScopedStore } from './cluster-stamp.js';
import { appendVerdict, parseVerdictFromEntry } from './verdict-log.js';
import { vrd0142Fixture } from './__fixtures__/vrd-0142.js';
import { VerdictSchema } from './verdict.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-cluster-chain-'));
  file = path.join(dir, 'evidence.jsonl');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const tick = (over: Partial<TickSummary> = {}): TickSummary => ({
  orbit: 'workloads', startedAt: '2026-10-08T10:00:00.000Z', finishedAt: '2026-10-08T10:00:20.000Z',
  namespace: 'apps', kinds: 4, attempted: 4, completed: 4, findings: 0, failed: [],
  kubeApi: 'ok', dailyCapReached: false, resourcesRead: { pods: 1 }, ...over,
});

async function readAll(store: JsonlAuditStore) {
  const out = [];
  for await (const e of store.read()) out.push(e);
  return out;
}

describe('hash chain stays valid when stamped entries join an old log (ADR 0013, PP9)', () => {
  test('3 unstamped verdicts + 2 stamped verdicts + a stamped tick verify, before and after a restart', async () => {
    const store = new JsonlAuditStore(file);
    for (const n of [1, 2, 3]) await appendVerdict(store, { ...vrd0142Fixture, id: `VRD-OLD-${n}` });
    expect(await store.verifyChain()).toMatchObject({ valid: true });

    const remote = clusterScopedStore(store, 'remote-b');
    for (const n of [1, 2]) await appendVerdict(remote, { ...vrd0142Fixture, id: `VRD-REMOTE-${n}` });
    await appendTickSummary(remote, tick());
    await appendTickSummary(store, tick());
    expect(await store.verifyChain()).toMatchObject({ valid: true });

    const entries = await readAll(store);
    const verdicts = entries.filter((e) => e.tool === 'verdict.append').map(parseVerdictFromEntry);
    expect(verdicts.map(clusterOf)).toEqual(['local', 'local', 'local', 'remote-b', 'remote-b']);
    const ticks = entries.filter((e) => e.tool === 'orbital.tick').map(parseTickSummaryFromEntry);
    expect(ticks.map((t) => clusterOf(t!))).toEqual(['remote-b', 'local']);

    const restarted = new JsonlAuditStore(file);
    expect(await restarted.verifyChain()).toMatchObject({ valid: true });
  });

  test('unstamped entries are written without any cluster key (byte-identical to before)', async () => {
    const store = new JsonlAuditStore(file);
    await appendVerdict(store, vrd0142Fixture);
    await appendTickSummary(store, tick());
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('"cluster"');
  });

  test('rollback safety: an older reader that does not know `cluster` strips it and still parses', async () => {
    const store = new JsonlAuditStore(file);
    await appendVerdict(clusterScopedStore(store, 'remote-b'), vrd0142Fixture);
    const [entry] = await readAll(store);
    const stored = (entry!.args as { verdict: unknown }).verdict;
    const oldReader = VerdictSchema.omit({ cluster: true }).parse(stored);
    expect('cluster' in oldReader).toBe(false);
  });
});
