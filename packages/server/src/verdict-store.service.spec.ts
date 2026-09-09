import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, appendVerdict, type Verdict } from '@orbital/core';
import { VerdictStoreService, deriveOrbitStatus } from './verdict-store.service.js';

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
});
