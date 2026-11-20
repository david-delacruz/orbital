// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/audit-log/src/logger.ts
import {
  AuditEntry,
  AuditEntryInput,
  AuditLogContext,
  AuditStore,
  SiemSink,
} from './types';

export class AuditLogger {
  constructor(private store: AuditStore, private siemSink?: SiemSink) {}

  async log(
    decision: AuditEntryInput['decision'],
    context: AuditLogContext
  ): Promise<AuditEntry> {
    const entry = await this.store.append({
      decision,
      ...context,
      args: context.args ?? {},
    });
    if (this.siemSink) {
      try {
        await this.siemSink.send(entry);
      } catch (err) {
        // H2 fix: include seq in error log for SIEM correlation
        console.error(`[SHIELD] AuditLogger: SIEM sink failed for seq=${entry.seq} (non-fatal):`, err);
      }
    }
    return entry;
  }
}
