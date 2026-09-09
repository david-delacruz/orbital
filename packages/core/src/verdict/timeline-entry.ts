import { z } from 'zod';

export const OrbitSchema = z.enum(['Identity', 'Workloads', 'Network', 'Posture', 'Orchestrator']);
export type Orbit = z.infer<typeof OrbitSchema>;

export const TimelineEntrySchema = z.object({
  time: z.string(),
  orbit: OrbitSchema,
  summary: z.string(),
  detail: z.string(),
  evidenceRef: z.string().optional(),
});
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;
