import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import {
  JsonlAuditStore, parseApprovalEventFromEntry, InMemoryApprovalBroker,
  type ApprovalBroker, type ApprovalRequest, type ApprovalOutcome, type NotificationSink,
  type ApprovalLifecycleEvent, type Verdict,
} from '@orbital/core';
import {
  createKubeClients, createTriageClient, createWorkloadsTrustedRegistry, runInvestigation,
  createListPodsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import { createOpenAI } from '@ai-craft/agent-llm';
import { startLocalTriageStub } from './stub-servers/local-triage-stub.js';
import { startByoVerdictStub } from './stub-servers/byo-verdict-stub.js';
import { LOCAL_TRIAGE_STUB_RESPONSES, BYO_VERDICT_STUB_RESPONSES } from './fixtures/stub-responses.js';
import { waitFor } from './wait-for.js';
// Direct source imports into @orbital/orchestrator's remediation module: this package builds
// ONLY src/index.ts, src/main.ts and src/remediation/main.ts as separate dist entrypoints
// (tsup.config.ts) -- http-server.ts/custody-store.ts are bundled INTO remediation/main.js, not
// separately exported. Per this phase's own instructions ("prefer the real HTTP surface for a
// genuine end-to-end proof -- import handleApplyRequest/http-server.ts directly in-process
// against the real rbac client"), importing the real .ts sources by relative path is the
// practical way to reach them from evals without modifying orchestrator's own public exports
// (which would be out-of-scope production-code drift for this proof phase).
import { createRemediationHttpServer, type HttpServerDeps, type CustodySink } from '../../packages/orchestrator/src/remediation/http-server.js';
import { CustodyCapturingNotificationSink, ResolutionChannelTracker, ConfirmationCodeStore } from '../../packages/orchestrator/src/remediation/custody-store.js';

const NAMESPACE = 'orbital-evals';
const CRB_NAME = 'suspicious-sa-cluster-admin';
const KUBECTL_CONTEXT = 'kind-orbital';
const FIXTURE_PATH = path.join(fileURLToPath(new URL('.', import.meta.url)), 'incidents', 'cluster-admin-sa.yaml');

type Rbac = ReturnType<typeof createKubeClients>['rbac'];

function plantFixture(): void {
  execSync(`kubectl --context ${KUBECTL_CONTEXT} apply -f ${FIXTURE_PATH} -n ${NAMESPACE}`, { stdio: 'pipe' });
}

function buildRegistry() {
  const { core, rbac } = createKubeClients();
  return createWorkloadsTrustedRegistry([
    createListPodsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
  ]);
}

/** Test-only in-memory NotificationSink: simulates a real Slack/webhook channel by capturing the
 *  real callbackToken the broker hands it, so the test can play the role of "the human who saw
 *  the Slack message" and call POST /approvals/:id/respond with it -- a real webhook/Slack
 *  endpoint isn't available in this sandboxed session. */
class CapturingNotificationSink implements NotificationSink {
  readonly captured = new Map<string, string>();
  async notify(request: ApprovalRequest & { callbackToken: string }): Promise<void> {
    this.captured.set(request.id, request.callbackToken);
  }
}

/** Test-only ApprovalBroker decorator: delegates everything to a real InMemoryApprovalBroker,
 *  only shortening the caller-supplied timeoutMs so Scenario 3 doesn't have to wait 15 real
 *  minutes for a genuine timeout to fire. Every other behavior (real token generation, real
 *  fail-closed-on-timeout, real timing-safe respond()) is exercised unmodified. */
class ShortTimeoutBroker implements ApprovalBroker {
  constructor(private readonly inner: ApprovalBroker, private readonly timeoutMs: number) {}
  request(req: ApprovalRequest): Promise<ApprovalOutcome> {
    const shortTimeoutAt = new Date(Date.now() + this.timeoutMs).toISOString();
    return this.inner.request({ ...req, timeoutMs: this.timeoutMs }, shortTimeoutAt);
  }
  respond(id: string, callbackToken: string, outcome: 'approve' | 'reject', by: string, at: string): boolean {
    return this.inner.respond(id, callbackToken, outcome, by, at);
  }
  isPending(id: string): boolean {
    return this.inner.isPending(id);
  }
}

interface BuildExecutorParams {
  store: JsonlAuditStore;
  rbac: Rbac;
  /** undefined = the "fresh install" condition (Scenarios 4-7): no Slack/webhook NotificationSink
   *  wired at all, matching main.ts's real behavior when both env vars are unset. */
  externalSink?: NotificationSink;
  timeoutMsOverride?: number;
}

function buildExecutorDeps(params: BuildExecutorParams): HttpServerDeps {
  const innerSink: NotificationSink = params.externalSink ?? { notify: async () => undefined };
  const custodySink: CustodySink & NotificationSink = new CustodyCapturingNotificationSink(innerSink);
  const realBroker = new InMemoryApprovalBroker(custodySink);
  const broker: ApprovalBroker = params.timeoutMsOverride
    ? new ShortTimeoutBroker(realBroker, params.timeoutMsOverride)
    : realBroker;
  return {
    broker, auditAppender: params.store, rbac: params.rbac, now: () => new Date().toISOString(),
    resolutionChannels: new ResolutionChannelTracker(), confirmationCodes: new ConfirmationCodeStore(),
    custodySink,
  };
}

function startExecutorServer(deps: HttpServerDeps): Promise<{ baseUrl: string; server: Server }> {
  return new Promise((resolve) => {
    const server = createRemediationHttpServer(deps);
    server.listen(0, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ baseUrl: `http://127.0.0.1:${port}`, server });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function postApply(baseUrl: string, verdict: Verdict): Promise<{ status: number; approvalId: string; confirmationCode: string }> {
  const res = await fetch(`${baseUrl}/apply`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ verdict }),
  });
  const body = (await res.json()) as { approvalId: string; confirmationCode: string };
  return { status: res.status, approvalId: body.approvalId, confirmationCode: body.confirmationCode };
}

async function postRespond(
  baseUrl: string, approvalId: string, callbackToken: string, outcome: 'approve' | 'reject',
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/approvals/${approvalId}/respond`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ callbackToken, outcome }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function postResolve(
  baseUrl: string, approvalId: string, outcome: 'approve' | 'reject', confirmationCode?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const payload: Record<string, unknown> = { outcome };
  if (confirmationCode !== undefined) payload.confirmationCode = confirmationCode;
  const res = await fetch(`${baseUrl}/apply/${approvalId}/resolve`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Only a 404 (real "not found yet") is a retryable/expected condition here -- anything else
 *  (RBAC denial, network failure, auth expiry, ...) is a real error and must surface immediately
 *  rather than being swallowed behind a generic wait-loop timeout. */
function isNotFoundError(err: unknown): boolean {
  return (err as { code?: number }).code === 404;
}

async function expectClusterRoleBindingDeleted(rbac: Rbac, name: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      await rbac.readClusterRoleBinding({ name });
    } catch (err) {
      if (isNotFoundError(err)) return;
      throw err;
    }
    if (Date.now() - start >= timeoutMs) throw new Error(`ClusterRoleBinding ${name} still exists after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function expectClusterRoleBindingExists(rbac: Rbac, name: string): Promise<void> {
  await rbac.readClusterRoleBinding({ name }); // throws if missing
}

/** Read-after-write wait: retries only on a real "not found yet" (404); any other error
 *  (RBAC denial, network failure, ...) rethrows immediately instead of hiding behind the
 *  wait-loop timeout. Mirrors expectClusterRoleBindingDeleted's fail-fast pattern. */
async function waitForClusterRoleBindingToExist(rbac: Rbac, name: string, timeoutMs = 10_000): Promise<void> {
  await waitFor(async () => {
    try {
      await rbac.readClusterRoleBinding({ name });
      return true;
    } catch (err) {
      if (isNotFoundError(err)) return undefined;
      throw err;
    }
  }, timeoutMs);
}

async function readApprovalEvents(store: JsonlAuditStore): Promise<ApprovalLifecycleEvent[]> {
  const events: ApprovalLifecycleEvent[] = [];
  for await (const entry of store.read()) {
    const parsed = parseApprovalEventFromEntry(entry);
    if (parsed) events.push(parsed);
  }
  return events;
}

async function waitForApprovalEvent(
  store: JsonlAuditStore, predicate: (e: ApprovalLifecycleEvent) => boolean, timeoutMs = 5000,
): Promise<ApprovalLifecycleEvent> {
  const start = Date.now();
  for (;;) {
    const events = await readApprovalEvents(store);
    const found = events.find(predicate);
    if (found) return found;
    if (Date.now() - start >= timeoutMs) throw new Error('waitForApprovalEvent: timed out waiting for matching approval event');
    await new Promise((r) => setTimeout(r, 150));
  }
}

describe('Phase 8 exit gate — apply-recommendations live-cluster proof (real kind cluster)', () => {
  let rbac: Rbac;
  let localStub: Awaited<ReturnType<typeof startLocalTriageStub>>;
  let byoStub: Awaited<ReturnType<typeof startByoVerdictStub>>;
  let store: JsonlAuditStore;
  let auditLogPath: string;
  const cleanupFns: Array<() => Promise<void>> = [];

  async function runClusterAdminInvestigation(): Promise<Verdict> {
    const triageClient = createTriageClient({
      local: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
      emergencyFallback: createOpenAI({ apiKey: 'stub', baseUrl: localStub.url, model: 'stub-triage', tier: 'routine' }),
    });
    const verdictClient = createOpenAI({ apiKey: 'stub', baseUrl: byoStub.url, model: 'stub-verdict', tier: 'routine' });
    const verdict = await runInvestigation('service-account-cluster-admin', {
      registry: buildRegistry(), namespace: NAMESPACE, triageClient, verdictClient, store,
    });
    if (!verdict) throw new Error('expected a verdict, got null');
    return verdict;
  }

  beforeAll(async () => {
    const clients = createKubeClients();
    rbac = clients.rbac;
    localStub = await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES);
    byoStub = await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES);

    auditLogPath = path.join(os.tmpdir(), `orbital-phase8-exit-gate-${Date.now()}.jsonl`);
    store = new JsonlAuditStore(auditLogPath);

    plantFixture();
    // Read-after-write safety margin: confirm the ClusterRoleBinding is genuinely visible via
    // the same client the investigation and executor will use before any scenario runs.
    await waitForClusterRoleBindingToExist(rbac, CRB_NAME);
  }, 60_000);

  afterAll(async () => {
    for (const fn of cleanupFns) await fn();
    await localStub.close();
    await byoStub.close();
    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  });

  test('Scenario 1: approve via an external (Slack/webhook-style) channel deletes the ClusterRoleBinding', async () => {
    // Precondition: beforeAll planted this fixture and confirmed it visible. Assert again here so
    // a violated precondition fails immediately with an attributable message.
    await expectClusterRoleBindingExists(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    expect(verdict.remediationAction).toEqual({ type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: CRB_NAME });

    const capturingSink = new CapturingNotificationSink();
    const deps = buildExecutorDeps({ store, rbac, externalSink: capturingSink });
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    const { status: applyStatus, approvalId } = await postApply(baseUrl, verdict);
    expect(applyStatus).toBe(202);

    const callbackToken = await waitFor(() => capturingSink.captured.get(approvalId));
    const { status: respondStatus, body: respondBody } = await postRespond(baseUrl, approvalId, callbackToken, 'approve');
    expect(respondStatus).toBe(200);
    expect(respondBody).toEqual({ accepted: true });

    await expectClusterRoleBindingDeleted(rbac, CRB_NAME);
    await closeServer(server);
  }, 30_000);

  test('Scenario 2: reject via an external (Slack/webhook-style) channel leaves the ClusterRoleBinding untouched', async () => {
    // Precondition: Scenario 1 must have genuinely deleted the binding before we re-plant.
    await expectClusterRoleBindingDeleted(rbac, CRB_NAME, 2000);

    plantFixture(); // re-plant: Scenario 1 genuinely deleted the binding
    await waitForClusterRoleBindingToExist(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    const capturingSink = new CapturingNotificationSink();
    const deps = buildExecutorDeps({ store, rbac, externalSink: capturingSink });
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    const { approvalId } = await postApply(baseUrl, verdict);
    const callbackToken = await waitFor(() => capturingSink.captured.get(approvalId));
    const { status: respondStatus } = await postRespond(baseUrl, approvalId, callbackToken, 'reject');
    expect(respondStatus).toBe(200);

    await new Promise((r) => setTimeout(r, 500)); // grace period: prove nothing async deletes it
    await expectClusterRoleBindingExists(rbac, CRB_NAME);
    await closeServer(server);
  }, 30_000);

  test('Scenario 3: an unanswered approval times out fail-closed — binding untouched, timed_out event recorded', async () => {
    // Precondition: Scenario 2 rejected, leaving the binding in place.
    await expectClusterRoleBindingExists(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    const capturingSink = new CapturingNotificationSink();
    const deps = buildExecutorDeps({ store, rbac, externalSink: capturingSink, timeoutMsOverride: 500 });
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    const { approvalId } = await postApply(baseUrl, verdict);
    // Never call /respond for this approvalId.

    const timedOutEvent = await waitForApprovalEvent(
      store, (e) => e.type === 'timed_out' && e.approvalId === approvalId, 5000,
    );
    expect(timedOutEvent.approvalId).toBe(approvalId);

    await new Promise((r) => setTimeout(r, 300)); // grace period past the timeout firing
    await expectClusterRoleBindingExists(rbac, CRB_NAME);
    await closeServer(server);
  }, 30_000);

  test('Scenario 4: approve via the UI token-free custody path (no Slack/webhook configured) deletes the ClusterRoleBinding', async () => {
    // Precondition: Scenario 3 timed out fail-closed, leaving the binding in place.
    await expectClusterRoleBindingExists(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    const deps = buildExecutorDeps({ store, rbac }); // no externalSink: the "fresh install" condition
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    const { approvalId, confirmationCode } = await postApply(baseUrl, verdict);
    const { status: resolveStatus } = await postResolve(baseUrl, approvalId, 'approve', confirmationCode);
    expect(resolveStatus).toBe(200);

    await expectClusterRoleBindingDeleted(rbac, CRB_NAME);

    const approvedEvent = await waitForApprovalEvent(store, (e) => e.type === 'approved' && e.approvalId === approvalId);
    expect(approvedEvent.channel).toBe('ui');
    await closeServer(server);
  }, 30_000);

  test('Scenario 5: reject via the UI token-free custody path leaves the ClusterRoleBinding untouched', async () => {
    // Precondition: Scenario 4 must have genuinely deleted the binding before we re-plant.
    await expectClusterRoleBindingDeleted(rbac, CRB_NAME, 2000);

    plantFixture(); // re-plant: Scenario 4 genuinely deleted the binding
    await waitForClusterRoleBindingToExist(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    const deps = buildExecutorDeps({ store, rbac });
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    const { approvalId, confirmationCode } = await postApply(baseUrl, verdict);
    const { status: resolveStatus } = await postResolve(baseUrl, approvalId, 'reject', confirmationCode);
    expect(resolveStatus).toBe(200);

    await new Promise((r) => setTimeout(r, 500));
    await expectClusterRoleBindingExists(rbac, CRB_NAME);

    const rejectedEvent = await waitForApprovalEvent(store, (e) => e.type === 'rejected' && e.approvalId === approvalId);
    expect(rejectedEvent.channel).toBe('ui');
    await closeServer(server);
  }, 30_000);

  test('Scenario 6: replaying an already-consumed confirmationCode is rejected without undoing the real approve', async () => {
    // Precondition: Scenario 5 rejected, leaving the binding in place.
    await expectClusterRoleBindingExists(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    const deps = buildExecutorDeps({ store, rbac });
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    const { approvalId, confirmationCode } = await postApply(baseUrl, verdict);
    const { status: firstStatus } = await postResolve(baseUrl, approvalId, 'approve', confirmationCode);
    expect(firstStatus).toBe(200);
    await expectClusterRoleBindingDeleted(rbac, CRB_NAME);

    const { status: replayStatus, body: replayBody } = await postResolve(baseUrl, approvalId, 'reject', confirmationCode);
    expect(replayStatus).toBe(403);
    expect(replayBody).toEqual({ error: 'invalid_confirmation_code' });

    // The no-op replay must not undo the first, successful approve.
    await expectClusterRoleBindingDeleted(rbac, CRB_NAME, 1000);
    await closeServer(server);
  }, 30_000);

  test('Scenario 7: missing/wrong confirmationCode is rejected without touching the cluster or locking out the real follow-up call', async () => {
    // Precondition: Scenario 6's successful approve must have genuinely deleted the binding
    // before we re-plant.
    await expectClusterRoleBindingDeleted(rbac, CRB_NAME, 2000);

    plantFixture(); // fresh re-plant, per this scenario's own spec
    await waitForClusterRoleBindingToExist(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    const deps = buildExecutorDeps({ store, rbac });
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    const { approvalId, confirmationCode: realCode } = await postApply(baseUrl, verdict);

    // Case A: missing confirmationCode entirely.
    const caseA = await postResolve(baseUrl, approvalId, 'approve');
    expect(caseA.status).toBe(403);
    expect(caseA.body).toEqual({ error: 'invalid_confirmation_code' });
    await expectClusterRoleBindingExists(rbac, CRB_NAME);

    // Case B: wrong confirmationCode (same entropy/shape as a real one, deliberately not it).
    const wrongCode = crypto.randomBytes(32).toString('hex');
    const caseB = await postResolve(baseUrl, approvalId, 'approve', wrongCode);
    expect(caseB.status).toBe(403);
    expect(caseB.body).toEqual({ error: 'invalid_confirmation_code' });
    await expectClusterRoleBindingExists(rbac, CRB_NAME);

    // Case C: proves no lockout — the real code still works after 2 failed guesses.
    const beforeCaseC = new Date().toISOString();
    const caseC = await postResolve(baseUrl, approvalId, 'approve', realCode);
    expect(caseC.status).toBe(200);
    await expectClusterRoleBindingDeleted(rbac, CRB_NAME);

    const events = await readApprovalEvents(store);
    const thisApprovalEvents = events.filter((e) => e.approvalId === approvalId);
    const resolutionEvents = thisApprovalEvents.filter((e) => e.type === 'approved' || e.type === 'executed' || e.type === 'outcome');
    expect(resolutionEvents.length).toBeGreaterThan(0);
    for (const e of resolutionEvents) {
      expect(e.timestamp >= beforeCaseC).toBe(true);
    }
    await closeServer(server);
  }, 30_000);

  test('Scenario 8: malformed remediationAction is rejected before touching the real cluster', async () => {
    // Precondition: Scenario 7's Case C successful approve must have genuinely deleted the
    // binding before this scenario re-plants and asserts it stays untouched.
    await expectClusterRoleBindingDeleted(rbac, CRB_NAME, 2000);

    plantFixture(); // fresh re-plant so this scenario has a real fixture to prove is untouched
    await waitForClusterRoleBindingToExist(rbac, CRB_NAME);

    const verdict = await runClusterAdminInvestigation();

    if (!verdict) throw new Error('expected a verdict, got null');
    const deps = buildExecutorDeps({ store, rbac });
    const { baseUrl, server } = await startExecutorServer(deps);
    cleanupFns.push(() => closeServer(server));

    // Malformed remediationAction: `resourceKind: 'NotARealKind'` is not one of
    // RemediationActionSchema's allowed resourceKind values ('RoleBinding' | 'ClusterRoleBinding')
    // -- this is exactly the unchecked-cast class of bug that commit 80036f5 fixed
    // (VerdictSchema.safeParse(body.verdict) in http-server.ts). Every other field is the real,
    // schema-conforming verdict produced by the real investigation, so this parse failure is
    // attributable specifically to remediationAction validation, not to some unrelated field.
    // POSTed directly at the real HTTP surface, backed by the real rbac client used by every
    // other scenario in this file -- not a mocked broker/unit double (unlike http-server.spec.ts's
    // existing unit coverage, whose fake broker never resolves).
    const malformedBody = {
      verdict: {
        ...verdict,
        remediationAction: { type: 'DeleteResource', resourceKind: 'NotARealKind', name: CRB_NAME },
      },
    };
    const res = await fetch(`${baseUrl}/apply`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(malformedBody),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_verdict');

    // The real ClusterRoleBinding fixture must be provably untouched by the rejected request.
    await expectClusterRoleBindingExists(rbac, CRB_NAME);
    await closeServer(server);
  }, 30_000);

  test('the full approval lifecycle event sequence appears in order across the 7 approval-creating scenarios (Scenario 8\'s malformed request never reaches the broker), and the evidence chain verifies', async () => {
    const chainResult = await store.verifyChain();
    expect(chainResult.valid).toBe(true);

    const events = await readApprovalEvents(store);
    const byApproval = new Map<string, ApprovalLifecycleEvent[]>();
    for (const e of events) {
      const list = byApproval.get(e.approvalId) ?? [];
      list.push(e);
      byApproval.set(e.approvalId, list);
    }

    expect(byApproval.size).toBe(7); // one approvalId per scenario

    for (const [, sequence] of byApproval) {
      expect(sequence[0]?.type).toBe('requested');
      const resolutionType = sequence[1]?.type;
      expect(['approved', 'rejected', 'timed_out']).toContain(resolutionType);
      if (resolutionType === 'approved') {
        expect(sequence[2]?.type).toBe('executed');
        expect(sequence[3]?.type).toBe('outcome');
        expect(sequence).toHaveLength(4);
      } else {
        expect(sequence).toHaveLength(2); // rejected/timed_out: no executed/outcome ever follows
      }
    }
  }, 15_000);
});
