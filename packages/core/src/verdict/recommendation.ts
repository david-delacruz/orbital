import { z } from 'zod';

// Additive: Verdict.dc.html's SUGGESTED MANIFESTS panel tags each manifest
// `reversible` or `destructive`, and shows an undo hint line for each
// (`undo: delete the policy` for reversible, `step 3 cannot be undone` for
// destructive).
export const SuggestedManifestTypeSchema = z.enum(['reversible', 'destructive']);
export type SuggestedManifestType = z.infer<typeof SuggestedManifestTypeSchema>;

export const SuggestedManifestSchema = z.object({
  name: z.string(),
  content: z.string(),
  type: SuggestedManifestTypeSchema.optional(),
  undoHint: z.string().optional(),
});
export type SuggestedManifest = z.infer<typeof SuggestedManifestSchema>;

// plan_v1.md line 48 names Recommendation's three components explicitly:
// "action, blast radius, reversibility". `reversibility` is required
// (not shown on the Verdict.dc.html screen artboard, but mandated by
// the intent contract itself); `reversibilityNote` is an optional
// free-text explanation, mirroring the confidence/confidenceRationale
// structured-value-plus-note pairing already used on VerdictSchema.
export const ReversibilitySchema = z.enum(['reversible', 'partially_reversible', 'irreversible']);
export type Reversibility = z.infer<typeof ReversibilitySchema>;

export const RecommendationSchema = z.object({
  action: z.string(),
  suggestedManifests: z.array(SuggestedManifestSchema),
  blastRadius: z.string(),
  reversibility: ReversibilitySchema,
  reversibilityNote: z.string().optional(),
});
export type Recommendation = z.infer<typeof RecommendationSchema>;
