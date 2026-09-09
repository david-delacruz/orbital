import { z } from 'zod';

export const EvidenceSchema = z.object({
  id: z.string(),
  source: z.string(),
  timestamp: z.string(),
  rawFields: z.record(z.string(), z.unknown()),
  rawEventRef: z.string(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;
