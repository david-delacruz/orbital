import { z } from 'zod';

export const TriageFindingSchema = z.object({
  incidentDetected: z.boolean(),
  subject: z.object({
    namespace: z.string(),
    pod: z.string().optional(),
    node: z.string().optional(),
    image: z.string().optional(),
    serviceAccount: z.string().optional(),
    /**
     * Eval-harness-only correlation key (see this plan's Fresh Review Resolution, THIRD
     * BLOCKING finding, and Assumption Ledger item 9). A real model is never prompted or
     * expected to populate this field — it exists so findSubjectPod() (find-subject-pod.ts,
     * P2.8) can resolve the real orbital.dev/incident-id pod label for a subject whose own
     * generated name (Deployment-backed pods) cannot be known in advance by a static stub
     * response. Always absent from a real, non-eval triage response.
     */
    incidentId: z.string().optional(),
  }),
  summary: z.string(),
  supportingEvidenceIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type TriageFinding = z.infer<typeof TriageFindingSchema>;
