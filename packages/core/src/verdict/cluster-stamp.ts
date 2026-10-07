import { createHash } from 'node:crypto';
import type { AuditStore } from '../audit-log/types.js';
import { TICK_TOOL, TickSummarySchema } from '../status/tick-summary.js';
import { LOCAL_CLUSTER_ID } from './cluster.js';
import { VerdictSchema, type Verdict } from './verdict.js';
import { VERDICT_TOOL } from './verdict-log.js';

const SEPARATOR = String.fromCharCode(31);

export function scopeFingerprint(fp: string, clusterId: string): string {
  if (clusterId === LOCAL_CLUSTER_ID) return fp;
  return 'fp-' + createHash('sha256').update(clusterId + SEPARATOR + fp).digest('hex').slice(0, 12);
}

/** ADR 0013 D13/D14. Local verdicts are returned untouched (same reference). A remote verdict never
 *  carries a remediation action, whatever `remediation.enabled` says. */
export function stampCluster(verdict: Verdict, clusterId: string): Verdict {
  if (clusterId === LOCAL_CLUSTER_ID) return verdict;
  if (verdict.cluster === clusterId) return verdict;
  if (verdict.cluster !== undefined) throw new Error(`verdict ${verdict.id} already stamped for cluster ${verdict.cluster}`);
  const { remediationAction: _dropped, fingerprint, ...rest } = verdict;
  return {
    ...rest,
    cluster: clusterId,
    ...(fingerprint !== undefined ? { fingerprint: scopeFingerprint(fingerprint, clusterId) } : {}),
  };
}

/** Wraps the store an investigation appends to, so remote verdicts and ticks are stamped before they are
 *  hashed (investigations append their own verdicts, so stamping after return would be too late). Local
 *  returns the store itself, so a single-cluster install writes the same bytes as before. */
export function clusterScopedStore(store: AuditStore, clusterId: string): AuditStore {
  if (clusterId === LOCAL_CLUSTER_ID) return store;
  return {
    append: (entry) => {
      if (entry.tool === VERDICT_TOOL) {
        const verdict = stampCluster(VerdictSchema.parse(entry.args.verdict), clusterId);
        return store.append({ ...entry, args: { ...entry.args, verdict } });
      }
      if (entry.tool === TICK_TOOL) {
        const tick = TickSummarySchema.parse(entry.args);
        if (tick.cluster !== undefined && tick.cluster !== clusterId) {
          throw new Error(`tick already stamped for cluster ${tick.cluster}`);
        }
        return store.append({ ...entry, args: { ...tick, cluster: clusterId } as unknown as Record<string, unknown> });
      }
      return store.append(entry);
    },
    read: (range) => store.read(range),
    verifyChain: () => store.verifyChain(),
    ...(store.rotateIfExpired
      ? { rotateIfExpired: (maxAgeMs: number, now?: number) => store.rotateIfExpired!(maxAgeMs, now) }
      : {}),
  };
}
