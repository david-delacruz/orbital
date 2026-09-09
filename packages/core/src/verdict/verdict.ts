import { z } from 'zod';
import { EvidenceSchema } from './evidence.js';
import { TimelineEntrySchema, OrbitSchema, type Orbit } from './timeline-entry.js';
import { CheckedSchema } from './checked.js';
import { RecommendationSchema } from './recommendation.js';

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
});
export type AffectedAsset = z.infer<typeof AffectedAssetSchema>;

export const InvestigationStepSchema = z.object({
  tier: z.enum(['SLM', 'LLM']),
  actor: z.string().optional(),
  description: z.string(),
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
