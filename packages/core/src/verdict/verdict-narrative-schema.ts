import { VerdictSchema } from './verdict.js';

/** The fields the verdict model authors; everything else on a Verdict is assembled in code. */
export const VerdictNarrativeSchema = VerdictSchema.pick({
  severity: true,
  confidenceRationale: true,
  title: true,
  whatHappened: true,
  recommendation: true,
}).extend({ checked: VerdictSchema.shape.checked.optional() });
