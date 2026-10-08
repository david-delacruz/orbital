import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { LOCAL_CLUSTER_ID, VerdictSchema } from '@orbital/core';
import type { ApprovalBroker, AuditAppender } from '@orbital/core';
import type { RbacAuthorizationV1Api } from '@kubernetes/client-node';
import { handleApplyRequest } from './approval-flow.js';
import type { ResolutionChannelTracker, ConfirmationCodeStore } from './custody-store.js';

/** Narrow structural subset of CustodyCapturingNotificationSink -- lets a fake satisfy this in
 *  tests without constructing a real notifier chain. `discard` is required alongside `take`
 *  because this same dependency is forwarded into handleApplyRequest's resolution continuation
 *  for post-resolution cleanup, not just used for the /resolve route's token handoff. */
export interface CustodySink {
  take(approvalId: string): string | undefined;
  discard(approvalId: string): void;
}

export interface HttpServerDeps {
  broker: ApprovalBroker;
  auditAppender: AuditAppender;
  rbac: RbacAuthorizationV1Api;
  now: () => string;
  resolutionChannels: ResolutionChannelTracker;
  confirmationCodes: ConfirmationCodeStore;
  custodySink: CustodySink;
}

const RESPOND_ROUTE = /^\/approvals\/([^/]+)\/respond$/;
const RESOLVE_ROUTE = /^\/apply\/([^/]+)\/resolve$/;

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(payload);
}

/**
 * The internal HTTP surface `remediation-executor` exposes. `server` is the single externally-
 * reachable front door for both the UI's "Apply" click and a Slack/webhook human's approval
 * click; it proxies both into this Pod over the cluster network (NetworkPolicy-scoped).
 */
export function createRemediationHttpServer(deps: HttpServerDeps): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = req.url ?? '';

      if (req.method === 'POST' && url === '/apply') {
        const body = (await readJsonBody(req)) as { verdict?: unknown };
        // Real runtime validation, not a bare cast: `remediationAction`'s allowed resourceKind
        // values and the RoleBinding/ClusterRoleBinding namespace invariant are enforced by
        // VerdictSchema itself (via RemediationActionSchema's superRefine) -- a single
        // safeParse() here covers both "malformed remediationAction shape" and "remediationAction
        // absent" (the latter parses fine since remediationAction is optional).
        const parsed = VerdictSchema.safeParse(body.verdict);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'invalid_verdict', issues: parsed.error.issues });
          return;
        }
        // Remediation acts on the cluster Orbital runs in only (ADR 0013 D14). A remote verdict never carries an
        // action; refuse one that does, and say why, before anything else.
        if (parsed.data.cluster !== undefined && parsed.data.cluster !== LOCAL_CLUSTER_ID) {
          sendJson(res, 400, { error: 'remote_cluster_verdict' });
          return;
        }
        if (!parsed.data.remediationAction) {
          sendJson(res, 400, { error: 'missing_remediation_action' });
          return;
        }
        const result = await handleApplyRequest(parsed.data, {
          broker: deps.broker, auditAppender: deps.auditAppender, rbac: deps.rbac, now: deps.now,
          resolutionChannels: deps.resolutionChannels, confirmationCodes: deps.confirmationCodes,
          custodySink: deps.custodySink,
        });
        sendJson(res, 202, result);
        return;
      }

      const respondMatch = req.method === 'POST' ? url.match(RESPOND_ROUTE) : null;
      if (respondMatch) {
        const approvalId = decodeURIComponent(respondMatch[1]);
        const body = (await readJsonBody(req)) as { callbackToken?: string; outcome?: string; by?: string };
        deps.resolutionChannels.record(approvalId, 'external');
        const accepted = deps.broker.respond(
          approvalId, body.callbackToken ?? '', body.outcome as 'approve' | 'reject', body.by ?? '', deps.now(),
        );
        if (!accepted) {
          sendJson(res, 409, { error: 'already_resolved_or_unknown' });
          return;
        }
        sendJson(res, 200, { accepted: true });
        return;
      }

      const resolveMatch = req.method === 'POST' ? url.match(RESOLVE_ROUTE) : null;
      if (resolveMatch) {
        const approvalId = decodeURIComponent(resolveMatch[1]);
        const body = (await readJsonBody(req)) as { outcome?: string; by?: string; confirmationCode?: string };
        if (body.outcome !== 'approve' && body.outcome !== 'reject') {
          sendJson(res, 400, { error: 'invalid_outcome' });
          return;
        }
        // FIRST, before touching the custody store or broker at all: validate the confirmation
        // code. A missing, wrong, or already-consumed code is one undifferentiated 403 --
        // deliberately not distinguished, since that would leak information to an
        // unauthenticated caller with no benefit to the legitimate one.
        if (!deps.confirmationCodes.consumeIfValid(approvalId, body.confirmationCode)) {
          sendJson(res, 403, { error: 'invalid_confirmation_code' });
          return;
        }
        const token = deps.custodySink.take(approvalId);
        if (token === undefined) {
          sendJson(res, 404, { error: 'no_pending_approval' });
          return;
        }
        deps.resolutionChannels.record(approvalId, 'ui');
        const accepted = deps.broker.respond(
          approvalId, token, body.outcome, body.by ?? 'control-room-ui', deps.now(),
        );
        if (!accepted) {
          sendJson(res, 409, { error: 'already_resolved_or_unknown' });
          return;
        }
        sendJson(res, 200, { accepted: true });
        return;
      }

      sendJson(res, 404, { error: 'not_found' });
    } catch (err) {
      console.error('[remediation-executor] request handler error:', err);
      sendJson(res, 400, { error: 'bad_request' });
    }
  });
}
