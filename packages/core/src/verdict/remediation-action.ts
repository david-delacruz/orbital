import { z } from 'zod';

export const RemediationResourceKindSchema = z.enum(['RoleBinding', 'ClusterRoleBinding']);
export type RemediationResourceKind = z.infer<typeof RemediationResourceKindSchema>;

export const RemediationActionSchema = z.object({
  type: z.literal('DeleteResource'),
  resourceKind: RemediationResourceKindSchema,
  name: z.string(),
  namespace: z.string().optional(), // present for RoleBinding, absent for ClusterRoleBinding
});
export type RemediationAction = z.infer<typeof RemediationActionSchema>;
