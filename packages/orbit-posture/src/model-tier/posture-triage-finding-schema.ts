import { z } from 'zod';

/**
 * One shared TriageFinding shape for both posture-orbit investigations (mirrors
 * orbit-identity's/orbit-workloads' own one-schema-many-optional-fields convention):
 * orphaned-powerful-serviceaccount needs serviceAccount/roleName/roleKind,
 * missing-default-deny-networkpolicy needs only namespace.
 */
export const TriageFindingSchema = z.object({
  incidentDetected: z.boolean(),
  subject: z.object({
    namespace: z.string(),
    serviceAccount: z.string().optional(),
    roleName: z.string().optional(),
    roleKind: z.enum(['Role', 'ClusterRole']).optional(),
    /**
     * Eval-harness-only correlation key (mirrors orbit-identity's/orbit-network's/
     * orbit-workloads' own subject.incidentId doc comment). A real model is never prompted
     * or expected to populate this field — it exists only for eval-harness correlation.
     * Always absent from a real, non-eval triage response.
     */
    incidentId: z.string().optional(),
  }),
  summary: z.string(),
  supportingEvidenceIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type TriageFinding = z.infer<typeof TriageFindingSchema>;
