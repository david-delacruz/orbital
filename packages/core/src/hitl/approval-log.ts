import { z } from 'zod';
import type { AuditEntry, AuditEntryInput } from '../audit-log/types.js';
import { RemediationActionSchema, type RemediationAction } from '../verdict/remediation-action.js';

/** Minimal structural subset of AuditStore — lets a remote HTTP-backed adapter (no read()/
 *  verifyChain()) satisfy this without a real AuditStore instance. audit-log/types.ts stays
 *  untouched, matching verdict-log.ts's own "never modify audit-log/*.ts" precedent. */
export interface AuditAppender {
  append(input: AuditEntryInput): Promise<AuditEntry>;
}

export type ApprovalLifecycleEventType =
  | 'requested' | 'approved' | 'rejected' | 'timed_out' | 'executed' | 'outcome';

export interface ApprovalLifecycleEvent {
  type: ApprovalLifecycleEventType;
  approvalId: string;
  verdictId: string;
  action: RemediationAction;
  timestamp: string; // ISO 8601, caller-supplied — never Date.now() inside
  by?: string;
  outcome?: 'success' | 'failure';
  errorMessage?: string;
  // Which surface resolved the approval. Optional/additive — only meaningful on
  // 'approved'/'rejected' events; undefined for 'requested'/'timed_out'/'executed'/'outcome'.
  channel?: 'ui' | 'external';
}

// Validates the reconstructed shape of an ApprovalLifecycleEvent recovered from
// AuditEntry.args (Record<string, unknown>, sourced from JSON.parse() of on-disk JSONL --
// see jsonl-store.ts's documented corruption modes). Matches parseVerdictFromEntry's
// (verdict-log.ts) contract: throw on malformed data rather than return a partially-garbage
// object.
const ApprovalLifecycleEventArgsSchema = z.object({
  approvalId: z.string(),
  verdictId: z.string(),
  action: RemediationActionSchema,
  by: z.string().optional(),
  outcome: z.enum(['success', 'failure']).optional(),
  errorMessage: z.string().optional(),
  channel: z.enum(['ui', 'external']).optional(),
});

const APPROVAL_TOOL_PREFIX = 'remediation.';
const APPROVAL_ACTOR = 'orbital-remediation-executor';
const APPROVAL_COMPLIANCE_MAPPING = ['SOC 2'] as const;

const DECISION_BY_EVENT_TYPE: Record<ApprovalLifecycleEventType, AuditEntryInput['decision']> = {
  requested: 'require_approval', approved: 'allow', rejected: 'block',
  timed_out: 'block', executed: 'log', outcome: 'log',
};

export async function appendApprovalEvent(
  store: AuditAppender, event: ApprovalLifecycleEvent,
): Promise<AuditEntry> {
  return store.append({
    timestamp: event.timestamp, actor: APPROVAL_ACTOR, tool: `${APPROVAL_TOOL_PREFIX}${event.type}`,
    args: {
      approvalId: event.approvalId, verdictId: event.verdictId, action: event.action,
      by: event.by, outcome: event.outcome, errorMessage: event.errorMessage,
      channel: event.channel,
    },
    decision: DECISION_BY_EVENT_TYPE[event.type],
    compliance_mapping: [...APPROVAL_COMPLIANCE_MAPPING],
  });
}

export function parseApprovalEventFromEntry(entry: AuditEntry): ApprovalLifecycleEvent | undefined {
  if (!entry.tool.startsWith(APPROVAL_TOOL_PREFIX)) return undefined;
  const type = entry.tool.slice(APPROVAL_TOOL_PREFIX.length) as ApprovalLifecycleEventType;
  const args = ApprovalLifecycleEventArgsSchema.parse(entry.args);
  return {
    type, approvalId: args.approvalId, verdictId: args.verdictId,
    action: args.action, timestamp: entry.timestamp,
    by: args.by,
    outcome: args.outcome,
    errorMessage: args.errorMessage,
    channel: args.channel,
  };
}
