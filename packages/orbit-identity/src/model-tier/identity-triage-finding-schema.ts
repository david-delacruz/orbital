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
    /**
     * Disambiguates excessive-permission-binding's Role/ClusterRole lookup when a namespaced
     * Role and a cluster-scoped ClusterRole share the same `roleName` string — the model
     * already sees `roleRef.kind` in the raw clusterData it is given (list_role_bindings'/
     * list_cluster_role_bindings' mapped `roleRef.kind` field) and is expected to report it
     * back here so the investigation can branch its lookup instead of guessing via a
     * combined-array scan. Optional: falls back to a combined-list scan when absent.
     */
    roleKind: z.enum(['Role', 'ClusterRole']).optional(),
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
