// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/audit-log/src/hash.ts
import * as crypto from 'crypto';
import { canonicalize } from 'json-canonicalize';
import type { AuditEntry } from './types';

export const GENESIS_HASH = '0'.repeat(64);

/**
 * Hashes entry_without_hash using JCS (RFC 8785) canonicalization.
 * entry_without_hash = all fields EXCEPT 'hash'
 *
 * When hmacKey is provided, uses HMAC-SHA-256 instead of plain SHA-256.
 * The HMAC key is a server-side secret never stored in the JSONL file —
 * an attacker cannot forge entries without it, preventing sophisticated
 * re-hashing attacks required for PCI-DSS / FFIEC non-repudiation.
 */
export function computeEntryHash(
  entryWithoutHash: Omit<AuditEntry, 'hash'>,
  hmacKey?: string
): string {
  const canonical = canonicalize(entryWithoutHash as Record<string, unknown>);
  if (hmacKey) {
    return crypto.createHmac('sha256', hmacKey).update(canonical, 'utf8').digest('hex');
  }
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}
