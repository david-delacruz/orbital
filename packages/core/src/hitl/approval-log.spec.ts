import { describe, test, expect } from 'vitest';
import type { AuditEntry, AuditEntryInput } from '../audit-log/types.js';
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
});
