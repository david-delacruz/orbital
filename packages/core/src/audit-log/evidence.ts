// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/audit-log/src/evidence.ts
import {
  AuditEntry,
  AuditStore,
  ComplianceControl,
  EvidenceBundle,
} from './types';

export async function exportEvidence(
  store: AuditStore,
  control: ComplianceControl,
  generatedAt: string // ISO 8601 — caller-supplied, never Date.now()
): Promise<EvidenceBundle> {
  const entries: AuditEntry[] = [];
  for await (const entry of store.read()) {
    if (entry.compliance_mapping?.includes(control)) {
      entries.push(entry);
    }
  }

  const byDecision: Record<string, number> = {};
  for (const e of entries) {
    byDecision[e.decision] = (byDecision[e.decision] ?? 0) + 1;
  }

  const timestamps = entries.map((e) => e.timestamp).sort();
  return {
    control,
    generatedAt,
    entries,
    summary: {
      total: entries.length,
      byDecision,
      period: {
        // M1 fix: use empty string for empty period (no entries), not generatedAt
        from: timestamps[0] ?? '',
        to: timestamps[timestamps.length - 1] ?? '',
      },
    },
  };
}
