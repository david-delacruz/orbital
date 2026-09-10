import { z } from 'zod';

/**
 * One shared TriageFinding shape for both identity-orbit investigations (mirrors
 * orbit-workloads' own one-schema-many-optional-fields convention, since the two
 * investigations' subjects only partially overlap: excessive-permission-binding needs
 * pod/serviceAccount/roleName, cross-namespace-role-binding needs roleBindingName).
 */
export const TriageFindingSchema = z.object({
  incidentDetected: z.boolean(),
  subject: z.object({
    namespace: z.string(),
    pod: z.string().optional(),
    serviceAccount: z.string().optional(),
    roleName: z.string().optional(),
    roleBindingName: z.string().optional(),
    /**
     * Eval-harness-only correlation key (mirrors orbit-network's/orbit-workloads' own
     * subject.incidentId doc comment). A real model is never prompted or expected to
     * populate this field — it exists only for eval-harness correlation. Always absent from
     * a real, non-eval triage response.
     */
    incidentId: z.string().optional(),
  }),
  summary: z.string(),
  supportingEvidenceIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type TriageFinding = z.infer<typeof TriageFindingSchema>;
