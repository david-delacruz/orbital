import { describe, test, expect, vi } from 'vitest';
import type {
  ApprovalBroker, ApprovalOutcome, ApprovalRequest, AuditAppender, AuditEntry, AuditEntryInput,
  Verdict, RemediationAction,
} from '@orbital/core';
import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import * as executeDeleteResourceModule from './execute-delete-resource.js';
import { ResolutionChannelTracker, ConfirmationCodeStore } from './custody-store.js';
import { handleApplyRequest } from './approval-flow.js';

const REMEDIATION_ACTION: RemediationAction = {
  type: 'DeleteResource', resourceKind: 'RoleBinding', name: 'evil-binding', namespace: 'ns1',
};

function fakeVerdict(overrides: Partial<Verdict> = {}): Verdict {
  return {
    id: 'VRD-1', severity: 'HIGH', confidence: 1, confidenceRationale: '', status: 'Open',
    issuedAt: '2026-01-01T00:00:00Z', title: 't', whatHappened: '', timeline: [], evidence: [],
    checked: [], recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: { namespace: 'ns1', pod: 'p' }, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] },
    relatedVerdicts: [], remediationAction: REMEDIATION_ACTION,
    ...overrides,
  };
}

/** Deferred broker: request() returns a controllable promise so the test can resolve/settle it
 *  at a chosen moment -- mirroring run.spec.ts/test-helpers.ts's own inline-fake convention. */
function fakeBroker(): { broker: ApprovalBroker; resolveOutcome: (o: ApprovalOutcome) => void; requestSpy: ReturnType<typeof vi.fn> } {
  let resolveOutcome!: (o: ApprovalOutcome) => void;
  const outcomePromise = new Promise<ApprovalOutcome>((resolve) => { resolveOutcome = resolve; });
  const requestSpy = vi.fn((_req: ApprovalRequest, _timeoutAt: string) => outcomePromise);
  const broker: ApprovalBroker = {
    request: requestSpy,
    respond: vi.fn().mockReturnValue(true),
    isPending: vi.fn().mockReturnValue(true),
  };
  return { broker, resolveOutcome, requestSpy };
}

function fakeAuditAppender(): { appender: AuditAppender; entries: AuditEntryInput[] } {
  const entries: AuditEntryInput[] = [];
  const appender: AuditAppender = {
    append: vi.fn(async (input: AuditEntryInput): Promise<AuditEntry> => {
      entries.push(input);
      return { ...input, seq: entries.length, hash: 'h', prevHash: 'p' };
    }),
  };
  return { appender, entries };
}

function fakeRbac(): RbacAuthorizationV1Api {
  return {} as unknown as RbacAuthorizationV1Api;
}

function fakeCustodySink(): { discard: (approvalId: string) => void } {
  return { discard: vi.fn((_approvalId: string) => {}) };
}

/** Flushes the entire microtask queue (not just a fixed number of ticks) by yielding to a real
 *  macrotask -- the approve path chains several sequential `await`s (safeAppend x3 +
 *  executeDeleteResource), so a fixed small number of Promise.resolve() hops is not reliably
 *  enough. */
async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('handleApplyRequest', () => {
  test('rejects synchronously if the verdict has no remediationAction', async () => {
    const { broker } = fakeBroker();
    const { appender } = fakeAuditAppender();
    const rbac = fakeRbac();

    await expect(
      handleApplyRequest(fakeVerdict({ remediationAction: undefined }), {
        broker, auditAppender: appender, rbac, now: () => '2026-01-01T00:00:00Z',
        resolutionChannels: new ResolutionChannelTracker(), confirmationCodes: new ConfirmationCodeStore(),
        custodySink: fakeCustodySink(),
      }),
    ).rejects.toThrow(/remediationAction/);
  });

  test('returns an approvalId and confirmationCode immediately, and appends a "requested" audit event', async () => {
    const { broker } = fakeBroker();
    const { appender, entries } = fakeAuditAppender();
    const rbac = fakeRbac();

    const result = await handleApplyRequest(fakeVerdict(), {
      broker, auditAppender: appender, rbac, now: () => '2026-01-01T00:00:00Z',
      resolutionChannels: new ResolutionChannelTracker(), confirmationCodes: new ConfirmationCodeStore(),
      custodySink: fakeCustodySink(),
    });

    expect(result.approvalId).toBeDefined();
    expect(result.confirmationCode).toMatch(/^[0-9a-f]{64}$/);
    expect(entries[0]).toMatchObject({ tool: 'remediation.requested' });
  });

  test('approve outcome -> calls executeDeleteResource exactly once and appends executed + outcome events', async () => {
    const executeSpy = vi.spyOn(executeDeleteResourceModule, 'executeDeleteResource').mockResolvedValue({ ok: true });
    const { broker, resolveOutcome } = fakeBroker();
    const { appender, entries } = fakeAuditAppender();
    const rbac = fakeRbac();
    const resolutionChannels = new ResolutionChannelTracker();

    const { approvalId } = await handleApplyRequest(fakeVerdict(), {
      broker, auditAppender: appender, rbac, now: () => '2026-01-01T00:00:01Z',
      resolutionChannels, confirmationCodes: new ConfirmationCodeStore(),
      custodySink: fakeCustodySink(),
    });

    resolutionChannels.record(approvalId, 'ui');
    resolveOutcome({ outcome: 'approve', by: 'alice', at: '2026-01-01T00:05:00Z' });
    await flushMicrotasks();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledWith(rbac, REMEDIATION_ACTION);
    const approvedEvent = entries.find((e) => e.tool === 'remediation.approved');
    expect(approvedEvent?.args).toMatchObject({ channel: 'ui', by: 'alice' });
    expect(entries.some((e) => e.tool === 'remediation.executed')).toBe(true);
    const outcomeEvent = entries.find((e) => e.tool === 'remediation.outcome');
    expect(outcomeEvent?.args).toMatchObject({ outcome: 'success' });

    executeSpy.mockRestore();
  });

  test('reject outcome -> never calls executeDeleteResource, appends a rejected event, no executed/outcome events', async () => {
    const executeSpy = vi.spyOn(executeDeleteResourceModule, 'executeDeleteResource');
    const { broker, resolveOutcome } = fakeBroker();
    const { appender, entries } = fakeAuditAppender();
    const rbac = fakeRbac();

    await handleApplyRequest(fakeVerdict(), {
      broker, auditAppender: appender, rbac, now: () => '2026-01-01T00:00:01Z',
      resolutionChannels: new ResolutionChannelTracker(), confirmationCodes: new ConfirmationCodeStore(),
      custodySink: fakeCustodySink(),
    });

    resolveOutcome({ outcome: 'reject', by: 'bob', at: '2026-01-01T00:05:00Z' });
    await flushMicrotasks();

    expect(executeSpy).not.toHaveBeenCalled();
    expect(entries.some((e) => e.tool === 'remediation.rejected')).toBe(true);
    expect(entries.some((e) => e.tool === 'remediation.executed')).toBe(false);
    expect(entries.some((e) => e.tool === 'remediation.outcome')).toBe(false);

    executeSpy.mockRestore();
  });

  test('timeout outcome -> never calls executeDeleteResource, appends a timed_out event with channel undefined, resolutionChannels.take() never called', async () => {
    const executeSpy = vi.spyOn(executeDeleteResourceModule, 'executeDeleteResource');
    const { broker, resolveOutcome } = fakeBroker();
    const { appender, entries } = fakeAuditAppender();
    const rbac = fakeRbac();
    const resolutionChannels = new ResolutionChannelTracker();
    const takeSpy = vi.spyOn(resolutionChannels, 'take');

    await handleApplyRequest(fakeVerdict(), {
      broker, auditAppender: appender, rbac, now: () => '2026-01-01T00:00:01Z',
      resolutionChannels, confirmationCodes: new ConfirmationCodeStore(),
      custodySink: fakeCustodySink(),
    });

    resolveOutcome({ outcome: 'reject', timedOut: true, at: '2026-01-01T00:15:00Z' });
    await flushMicrotasks();

    expect(executeSpy).not.toHaveBeenCalled();
    const timedOutEvent = entries.find((e) => e.tool === 'remediation.timed_out');
    expect(timedOutEvent?.args).toMatchObject({ channel: undefined });
    expect(takeSpy).not.toHaveBeenCalled();

    executeSpy.mockRestore();
  });

  test('timeout outcome -> cleans up the confirmationCode and custody-sink entries for that approvalId (no unbounded leak)', async () => {
    const executeSpy = vi.spyOn(executeDeleteResourceModule, 'executeDeleteResource');
    const { broker, resolveOutcome } = fakeBroker();
    const { appender } = fakeAuditAppender();
    const rbac = fakeRbac();
    const confirmationCodes = new ConfirmationCodeStore();
    const discardCodeSpy = vi.spyOn(confirmationCodes, 'discard');
    const custodySink = fakeCustodySink();

    const { approvalId } = await handleApplyRequest(fakeVerdict(), {
      broker, auditAppender: appender, rbac, now: () => '2026-01-01T00:00:01Z',
      resolutionChannels: new ResolutionChannelTracker(), confirmationCodes, custodySink,
    });

    resolveOutcome({ outcome: 'reject', timedOut: true, at: '2026-01-01T00:15:00Z' });
    await flushMicrotasks();

    expect(discardCodeSpy).toHaveBeenCalledWith(approvalId);
    expect(custodySink.discard).toHaveBeenCalledWith(approvalId);

    executeSpy.mockRestore();
  });

  test('approve outcome where executeDeleteResource fails -> outcome event records failure + error', async () => {
    const executeSpy = vi.spyOn(executeDeleteResourceModule, 'executeDeleteResource')
      .mockResolvedValue({ ok: false, error: 'delete boom' });
    const { broker, resolveOutcome } = fakeBroker();
    const { appender, entries } = fakeAuditAppender();
    const rbac = fakeRbac();

    await handleApplyRequest(fakeVerdict(), {
      broker, auditAppender: appender, rbac, now: () => '2026-01-01T00:00:01Z',
      resolutionChannels: new ResolutionChannelTracker(), confirmationCodes: new ConfirmationCodeStore(),
      custodySink: fakeCustodySink(),
    });

    resolveOutcome({ outcome: 'approve', by: 'alice', at: '2026-01-01T00:05:00Z' });
    await flushMicrotasks();

    const outcomeEvent = entries.find((e) => e.tool === 'remediation.outcome');
    expect(outcomeEvent?.args).toMatchObject({ outcome: 'failure', errorMessage: 'delete boom' });

    executeSpy.mockRestore();
  });
});
