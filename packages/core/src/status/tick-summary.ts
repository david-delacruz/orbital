import { z } from 'zod';
import type { AuditEntry } from '../audit-log/types.js';
import type { AuditAppender } from '../hitl/approval-log.js';
import { ALL_FAILURE_CAUSES } from './failure-causes.js';
import { ClusterIdSchema } from '../verdict/cluster.js';

/** One summary per orbit run, written to the hash-chained evidence log so the server can tell what
 *  actually happened (what ran, what failed and why, what was read) even when nothing was found.
 *
 *  Every string is an enum, a fixed regex or a member of the closed failure-cause set, so no
 *  cluster or provider text can enter an entry (ADR 0010 D6). */
export const RESOURCE_KEYS = [
  'pods', 'deployments', 'events', 'rolebindings', 'clusterrolebindings',
  'roles', 'clusterroles', 'networkpolicies', 'services',
] as const;
export type ResourceKey = (typeof RESOURCE_KEYS)[number];

export const TICK_ORBITS = ['workloads', 'network', 'identity', 'posture'] as const;
export type TickOrbit = (typeof TICK_ORBITS)[number];

/** Aggregated multi-namespace ticks sum kind-runs over the visited namespaces (ADR 0011 D9). */
const bigCount = z.number().int().min(0).max(1_000_000);

/** Present only on aggregated ticks (more than one namespace watched): a closed enum and small
 *  integers, never a namespace name, so the entry stays free of cluster text. */
export const TickScopeSchema = z.object({
  mode: z.enum(['all', 'list', 'selector']),
  total: bigCount,
  visited: bigCount,
  billed: bigCount,
  deferred: bigCount,
  /** The per-run spend cap ended the run early (ADR 0011 D-budget-deferral): `deferred` and the untried
   *  kinds of the last namespace wait for the next tick. Written only when true; never a failure. */
  budgetHalted: z.literal(true).optional(),
}).strict();

export const TickSummarySchema = z.object({
  orbit: z.enum(TICK_ORBITS),
  /** Additive (ADR 0013): the remote cluster this run observed; absent = the local cluster, so every tick
   *  written before this existed keeps parsing and a local tick is byte-identical to today's. */
  cluster: ClusterIdSchema.optional(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
  /** The single watched namespace. Absent on aggregated ticks (see `scope`). */
  namespace: z.string().regex(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/).optional(),
  kinds: bigCount,
  attempted: bigCount,
  completed: bigCount,
  findings: bigCount,
  failed: z.array(z.object({
    kind: z.string().regex(/^[a-z0-9-]{1,64}$/),
    reason: z.enum(['budget', 'timeout', 'context', 'error']),
    cause: z.enum(ALL_FAILURE_CAUSES).nullable(),
  }).strict()).max(64),
  /** Exact number of failed kind-runs when `failed` lists only distinct triples (aggregated ticks). */
  failedCount: bigCount.optional(),
  scope: TickScopeSchema.optional(),
  kubeApi: z.enum(['ok', 'unreachable', 'unauthorized', 'error', 'unknown']),
  dailyCapReached: z.boolean(),
  resourcesRead: z.partialRecord(z.enum(RESOURCE_KEYS), z.number().int().min(0)),
}).strict();

export type TickSummary = z.infer<typeof TickSummarySchema>;

/** Failed kind-runs in a tick: the exact count when the tick carries one, else the list length (every
 *  legacy single-namespace tick lists one entry per failure). */
export function tickFailedCount(tick: Pick<TickSummary, 'failed' | 'failedCount'>): number {
  return tick.failedCount ?? tick.failed.length;
}

export const TICK_TOOL = 'orbital.tick';
const TICK_ACTOR = 'orbital-orchestrator';

export async function appendTickSummary(store: AuditAppender, summary: TickSummary): Promise<AuditEntry> {
  const args = TickSummarySchema.parse(summary);
  return store.append({
    timestamp: args.finishedAt,
    actor: TICK_ACTOR,
    tool: TICK_TOOL,
    args: args as unknown as Record<string, unknown>,
    decision: 'log',
    // No compliance_mapping: ticks are operational telemetry (thousands a day) and must not enter SOC 2 exports.
  });
}

/** Returns undefined for any other entry; throws when a tick entry is malformed (the caller skips
 *  and logs it, as for verdicts). */
export function parseTickSummaryFromEntry(entry: AuditEntry): TickSummary | undefined {
  if (entry.tool !== TICK_TOOL) return undefined;
  return TickSummarySchema.parse(entry.args);
}
