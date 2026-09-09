import { z } from 'zod';

export const CheckedSchema = z.object({
  claim: z.string(),
  reason: z.string(),
  reassuring: z.boolean(),
});
export type Checked = z.infer<typeof CheckedSchema>;
