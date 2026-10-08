import type { AuditEntry, AuditStore, ComplianceControl } from '../audit-log/types.js';
import { VerdictSchema, type Verdict } from './verdict.js';

/**
 * `AuditEntryInput` (packages/core/src/audit-log/types.ts) is shaped for
 * tool-call policy decisions (actor/tool/args/decision), not a generic
 * "append arbitrary JSON" method. This module is the ONLY place that
 * bridges a validated Verdict into that shape and back — audit-log/*.ts
 * itself is never modified (see docs/plans/2026-09-09-plan-phase-1-...
 * -plan.md, "Plan-vs-Code Gaps").
 */
export const VERDICT_TOOL = 'verdict.append';
const VERDICT_ACTOR = 'orbital-orchestrator';
const VERDICT_COMPLIANCE_MAPPING: ComplianceControl[] = ['SOC 2'];

export async function appendVerdict(store: AuditStore, candidate: unknown): Promise<AuditEntry> {
  const verdict = VerdictSchema.parse(candidate);
  return store.append({
    timestamp: verdict.issuedAt,
    actor: VERDICT_ACTOR,
    tool: VERDICT_TOOL,
    args: { verdict },
    decision: 'log',
    compliance_mapping: VERDICT_COMPLIANCE_MAPPING,
  });
}

export function parseVerdictFromEntry(entry: AuditEntry): Verdict {
  if (entry.tool !== VERDICT_TOOL) {
    throw new Error(`AuditEntry seq=${entry.seq} is not a verdict entry (tool=${entry.tool})`);
  }
  const args = entry.args as { verdict?: unknown };
  return VerdictSchema.parse(args.verdict);
}
