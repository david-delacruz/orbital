import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { AuditEntry, AuditEntryInput } from '../audit-log/types.js';
import { JsonlAuditStore } from '../audit-log/jsonl-store.js';
import type { RemediationAction } from '../verdict/remediation-action.js';
import {
  appendApprovalEvent,
  parseApprovalEventFromEntry,
  type ApprovalLifecycleEvent,
  type ApprovalLifecycleEventType,
  type AuditAppender,
} from './approval-log.js';

function makeStore(): AuditAppender & { entries: AuditEntry[] } {
  const entries: AuditEntry[] = [];
  return {
    entries,
    async append(input: AuditEntryInput): Promise<AuditEntry> {
      const entry: AuditEntry = {
        ...input,
        seq: entries.length + 1,
        hash: `hash-${entries.length + 1}`,
        prevHash: entries.length === 0 ? 'GENESIS' : entries[entries.length - 1]!.hash,
      };
      entries.push(entry);
      return entry;
    },
  };
}

const action: RemediationAction = {
  type: 'DeleteResource',
  resourceKind: 'ClusterRoleBinding',
  name: 'default-cluster-admin',
};

function makeEvent(overrides?: Partial<ApprovalLifecycleEvent>): ApprovalLifecycleEvent {
  return {
    type: 'requested',
    approvalId: 'appr-001',
    verdictId: 'VRD-0142',
    action,
    timestamp: '2026-09-11T00:00:00.000Z',
    ...overrides,
  };
}

const DECISION_BY_EVENT_TYPE: Record<ApprovalLifecycleEventType, AuditEntryInput['decision']> = {
  requested: 'require_approval',
  approved: 'allow',
  rejected: 'block',
  timed_out: 'block',
  executed: 'log',
  outcome: 'log',
};

let tmpFile: string;

beforeEach(() => {
  tmpFile = path.join(os.tmpdir(), `orbital-approval-log-test-${Math.random().toString(36).slice(2)}.jsonl`);
});

afterEach(() => {
  if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  if (fs.existsSync(`${tmpFile}.lock`)) fs.unlinkSync(`${tmpFile}.lock`);
});

describe('appendApprovalEvent / parseApprovalEventFromEntry', () => {
  for (const type of Object.keys(DECISION_BY_EVENT_TYPE) as ApprovalLifecycleEventType[]) {
    test(`${type} event produces the correct AuditEntry tool/decision/compliance_mapping`, async () => {
      const store = makeStore();
      const event = makeEvent({ type });
      const entry = await appendApprovalEvent(store, event);

      expect(entry.tool).toBe(`remediation.${type}`);
      expect(entry.decision).toBe(DECISION_BY_EVENT_TYPE[type]);
      expect(entry.compliance_mapping).toEqual(['SOC 2']);
    });

    test(`${type} event round-trips through parseApprovalEventFromEntry unchanged`, async () => {
      const store = makeStore();
      const event = makeEvent({ type });
      const entry = await appendApprovalEvent(store, event);

      expect(parseApprovalEventFromEntry(entry)).toEqual(event);
    });
  }

  test('a non-remediation.* entry (e.g. a real verdict.append entry) makes parseApprovalEventFromEntry return undefined', async () => {
    const store = makeStore();
    const entry = await store.append({
      timestamp: '2026-09-11T00:00:00.000Z',
      actor: 'orbital-orchestrator',
      tool: 'verdict.append',
      args: { verdict: {} },
      decision: 'log',
      compliance_mapping: ['SOC 2'],
    });

    expect(parseApprovalEventFromEntry(entry)).toBeUndefined();
  });

  test("round-trips an 'approved' event with channel: 'ui'", async () => {
    const store = makeStore();
    const event = makeEvent({ type: 'approved', by: 'jsmith@...', channel: 'ui' });
    const entry = await appendApprovalEvent(store, event);

    expect(parseApprovalEventFromEntry(entry)).toEqual(event);
  });

  test("round-trips an 'approved' event with channel: 'external'", async () => {
    const store = makeStore();
    const event = makeEvent({ type: 'approved', by: 'external-webhook', channel: 'external' });
    const entry = await appendApprovalEvent(store, event);

    expect(parseApprovalEventFromEntry(entry)).toEqual(event);
  });

  test('an event with channel omitted round-trips with channel: undefined, not a stored null/"undefined" string', async () => {
    const store = makeStore();
    const event = makeEvent({ type: 'requested' });
    const entry = await appendApprovalEvent(store, event);

    const parsed = parseApprovalEventFromEntry(entry);
    expect(parsed?.channel).toBeUndefined();
    expect((entry.args as Record<string, unknown>).channel).toBeUndefined();
  });

  test('parseApprovalEventFromEntry throws when args.action fails RemediationActionSchema validation', async () => {
    const store = makeStore();
    const event = makeEvent();
    const entry = await appendApprovalEvent(store, event);
    const corrupted: AuditEntry = {
      ...entry,
      args: { ...(entry.args as Record<string, unknown>), action: { type: 'DeleteResource', resourceKind: 'Role', name: 'x' } },
    };

    expect(() => parseApprovalEventFromEntry(corrupted)).toThrow();
  });

  test('parseApprovalEventFromEntry throws when args.approvalId is missing/non-string', async () => {
    const store = makeStore();
    const event = makeEvent();
    const entry = await appendApprovalEvent(store, event);
    const corrupted: AuditEntry = {
      ...entry,
      args: { ...(entry.args as Record<string, unknown>), approvalId: 12345 },
    };

    expect(() => parseApprovalEventFromEntry(corrupted)).toThrow();
  });

  test('channel round-trips correctly through a real JsonlAuditStore (present when set, genuinely undefined when omitted) via actual disk serialization', async () => {
    const store = new JsonlAuditStore(tmpFile);

    const withChannel = makeEvent({ type: 'approved', by: 'jsmith@...', channel: 'ui' });
    const entryWithChannel = await appendApprovalEvent(store, withChannel);
    expect(parseApprovalEventFromEntry(entryWithChannel)).toEqual(withChannel);

    const withoutChannel = makeEvent({ type: 'requested' });
    const entryWithoutChannel = await appendApprovalEvent(store, withoutChannel);
    const onDisk: unknown[] = [];
    for await (const e of store.read()) onDisk.push(e);
    const rawArgs = onDisk[1] as AuditEntry;
    expect((rawArgs.args as Record<string, unknown>).channel).toBeUndefined();
    const parsed = parseApprovalEventFromEntry(entryWithoutChannel);
    expect(parsed?.channel).toBeUndefined();
    expect(parsed).toEqual(withoutChannel);
  });
});
