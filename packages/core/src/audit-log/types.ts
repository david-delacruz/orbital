// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/audit-log/src/types.ts
export type ComplianceControl = 'PCI-DSS' | 'FFIEC' | 'SOC 2';

export interface AuditEntry {
  seq: number;
  hash: string;        // hex SHA-256 of canonical(entry_without_hash)
  prevHash: string;    // hex SHA-256 of prior entry (GENESIS_HASH for seq=1)
  timestamp: string;   // ISO 8601, caller-supplied
  actor: string;       // who triggered the decision (agent id / user id)
  tool: string;        // tool name
  args: Record<string, unknown>; // redacted copy — callers must pre-redact secrets
  decision: 'allow' | 'block' | 'require_approval' | 'log';
  threatId?: string;
  ruleId?: string;
  compliance_mapping?: ComplianceControl[];
  tenantId?: string;
}

// Input to append — everything except seq/hash/prevHash (store fills those)
export type AuditEntryInput = Omit<AuditEntry, 'seq' | 'hash' | 'prevHash'>;

export interface AuditRange {
  fromSeq?: number;
  toSeq?: number;
}

export interface AuditStore {
  append(entry: AuditEntryInput): Promise<AuditEntry>;
  read(range?: AuditRange): AsyncIterable<AuditEntry>;
  /**
   * REM-FIX CRITICAL (post-close holistic recheck): `corruptionDetected` distinguishes "valid
   * chain, no corruption seen" from "corruption detected, cannot fully verify" -- a chain can
   * be internally consistent among the entries it COULD read (`valid: true`) while a skipped,
   * unparseable line (e.g. a torn write) means the chain is incomplete. Optional so existing
   * AuditStore implementers/fakes (e.g. orbit-workloads' test-helpers.ts) remain valid without
   * change.
   */
  verifyChain(): Promise<{ valid: boolean; brokenAt?: number; corruptionDetected?: boolean }>;
  /**
   * Time-based retention: renames the live file wholesale to a frozen, timestamped archive
   * segment once its OLDEST surviving entry is older than maxAgeMs, so the next append() starts
   * a brand-new chain at GENESIS_HASH — never edits any entry's hash/prevHash in place (see
   * jsonl-store.ts's JsonlAuditStore.rotateIfExpired doc comment for the full rationale).
   * Optional so existing AuditStore implementers/fakes (matching verifyChain()'s own precedent)
   * remain valid without change; a fake that omits it is simply never rotated.
   */
  rotateIfExpired?(maxAgeMs: number, now?: number): Promise<{ rotated: boolean; rotatedTo?: string }>;
}

export interface SiemSink {
  send(entry: AuditEntry): Promise<void>;
}

export interface AuditLogContext {
  timestamp: string;   // ISO 8601 — caller supplies; never Date.now() inside
  actor: string;
  tool: string;
  args: Record<string, unknown>;
  tenantId?: string;
  threatId?: string;
  ruleId?: string;
  compliance_mapping?: ComplianceControl[];
}

export interface EvidenceBundle {
  control: ComplianceControl;
  generatedAt: string; // ISO 8601
  entries: AuditEntry[];
  summary: {
    total: number;
    byDecision: Record<string, number>;
    period: { from: string; to: string };
  };
}
