import { z } from 'zod';

export const TriageFindingSchema = z.object({
  incidentDetected: z.boolean(),
  subject: z.object({
    namespace: z.string(),
    networkPolicyName: z.string().optional(),
    serviceName: z.string().optional(),
    /**
     * Eval-harness-only correlation key (mirrors orbit-workloads'
     * model-tier/triage-finding-schema.ts's own subject.incidentId doc comment). A real model
     * is never prompted or expected to populate this field — it exists only for eval-harness
     * correlation. Always absent from a real, non-eval triage response.
     */
    incidentId: z.string().optional(),
  }),
  summary: z.string(),
  supportingEvidenceIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type TriageFinding = z.infer<typeof TriageFindingSchema>;
