import { z } from 'zod';

export const RemediationResourceKindSchema = z.enum(['RoleBinding', 'ClusterRoleBinding']);
export type RemediationResourceKind = z.infer<typeof RemediationResourceKindSchema>;

export const RemediationActionSchema = z
  .object({
    type: z.literal('DeleteResource'),
    resourceKind: RemediationResourceKindSchema,
    name: z.string(),
    namespace: z.string().optional(), // present for RoleBinding, absent for ClusterRoleBinding
  })
  .superRefine((action, ctx) => {
    if (action.resourceKind === 'RoleBinding' && !action.namespace) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'namespace is required when resourceKind is RoleBinding',
        path: ['namespace'],
      });
    }
    if (action.resourceKind === 'ClusterRoleBinding' && action.namespace !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'namespace must be absent when resourceKind is ClusterRoleBinding',
        path: ['namespace'],
      });
    }
  });
export type RemediationAction = z.infer<typeof RemediationActionSchema>;
