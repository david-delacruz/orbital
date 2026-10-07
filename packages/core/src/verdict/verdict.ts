import { z } from 'zod';
import { EvidenceSchema } from './evidence.js';
import { TimelineEntrySchema, OrbitSchema, type Orbit } from './timeline-entry.js';
import { CheckedSchema } from './checked.js';
import { RecommendationSchema } from './recommendation.js';
import { RemediationActionSchema } from './remediation-action.js';
import { ClusterIdSchema } from './cluster.js';

export const SeveritySchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
export type Severity = z.infer<typeof SeveritySchema>;

export const VerdictStatusSchema = z.enum(['Open', 'Investigating', 'Resolved', 'Dismissed', 'Inconclusive']);
export type VerdictStatus = z.infer<typeof VerdictStatusSchema>;

export const AffectedAssetSchema = z.object({
  pod: z.string().optional(),
  namespace: z.string().optional(),
  node: z.string().optional(),
  image: z.string().optional(),
  serviceAccount: z.string().optional(),
  owner: z.string().optional(),
  // Additive: Verdict.dc.html's AFFECTED ASSET panel shows a `replicas` row
  // (e.g. "3 · 2 nominal"). Kept as a free-text string -- the screen's own
  // rendered format is a single string, not a structured {total, nominal}
  // shape, and there's no evidence a structured shape is needed yet.
  replicas: z.string().optional(),
});
export type AffectedAsset = z.infer<typeof AffectedAssetSchema>;

export const InvestigationStepSchema = z.object({
  tier: z.enum(['SLM', 'LLM']),
  actor: z.string().optional(),
  description: z.string(),
  // Additive: Verdict.dc.html's INVESTIGATION TRACE shows an elapsed time
  // next to each step (e.g. "0.4 s", "11 s").
  durationSeconds: z.number().optional(),
});
export type InvestigationStep = z.infer<typeof InvestigationStepSchema>;

export const InvestigationTraceSchema = z.object({
  durationSeconds: z.number(),
  costEur: z.number(),
  steps: z.array(InvestigationStepSchema),
});
export type InvestigationTrace = z.infer<typeof InvestigationTraceSchema>;

// NOTE: `severity` is a deliberate addition beyond the design doc's literal
// {id, title, orbit, issuedAt, relation} shape — see this plan's
// "Differences From Agreement" section. It represents the screen's
// `severityDot` field, which cannot be derived from the other 5 fields.
export const RelatedVerdictSchema = z.object({
  id: z.string(),
  title: z.string(),
  orbit: OrbitSchema,
  severity: SeveritySchema.optional(),
  issuedAt: z.string(),
  relation: z.string(),
});
export type RelatedVerdict = z.infer<typeof RelatedVerdictSchema>;

export const VerdictSchema = z.object({
  id: z.string(),
  severity: SeveritySchema,
  confidence: z.number().min(0).max(1),
  confidenceRationale: z.string(),
  status: VerdictStatusSchema,
  issuedAt: z.string(),
  title: z.string(),
  whatHappened: z.string(),
  timeline: z.array(TimelineEntrySchema),
  evidence: z.array(EvidenceSchema),
  checked: z.array(CheckedSchema),
  recommendation: RecommendationSchema,
  affectedAsset: AffectedAssetSchema,
  investigationTrace: InvestigationTraceSchema,
  relatedVerdicts: z.array(RelatedVerdictSchema),
  // Additive: Verdict.dc.html's "WHY CONFIDENCE 0.86" panel shows a
  // structured breakdown of negative-weighted factors below the lead
  // `confidenceRationale` sentence (e.g. "-0.08 the user has not been
  // asked to confirm the session"). Kept alongside `confidenceRationale`,
  // not a replacement for it.
  confidenceFactors: z.array(z.object({ delta: z.number(), reason: z.string() })).optional(),
  // Additive: populated deterministically (Phase 3) from the raw roleBindings/
  // clusterRoleBindings tool data when a remediation is offered for the verdict — never from
  // LLM free text. Optional so every existing verdict fixture across all orbits keeps parsing.
  remediationAction: RemediationActionSchema.optional(),
  // Additive: deterministic identity of the underlying issue (see fingerprint.ts), stamped by the
  // orbit that built the verdict. Lets the control room fold repeats without reading titles.
  // Optional so every verdict stored before this existed keeps parsing.
  fingerprint: z.string().optional(),
  // Additive (ADR 0013): id of the remote cluster this verdict is about; absent = local, so every verdict
  // stored before this existed keeps parsing and local verdicts are never stamped.
  cluster: ClusterIdSchema.optional(),
});
export type Verdict = z.infer<typeof VerdictSchema>;

/**
 * `orbitsInvolved` is intentionally NOT a stored Verdict field (per the
 * design doc and docs/screens/verdict-detail-fields.md, which both note
 * it is derivable from distinct orbits in `timeline`) — it is a pure
 * helper the server/UI (Phase 4) can call instead of storing a
 * denormalized count.
 */
export function orbitsInvolved(verdict: Verdict): Orbit[] {
  return Array.from(new Set(verdict.timeline.map((t) => t.orbit)));
}
