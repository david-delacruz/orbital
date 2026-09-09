import * as fs from 'node:fs';
import type { PolicyArtifact } from '@orbital/core';
import { WORKLOADS_POLICY } from '@orbital/orbit-workloads';

/** Reads the ConfigMap-mounted, values.yaml-derived policy.json (Durable Decision 5). An
 *  unset path, a missing file, or an empty `{}` (the chart's own "unconfigured" default) all
 *  fall back to the existing hardcoded WORKLOADS_POLICY — never throws at startup. */
export function loadPolicyArtifact(policyPath: string | undefined): PolicyArtifact {
  if (!policyPath) return WORKLOADS_POLICY;
  let raw: string;
  try {
    raw = fs.readFileSync(policyPath, 'utf8');
  } catch (err) {
    console.warn(`[orchestrator] policy file "${policyPath}" not readable, falling back to WORKLOADS_POLICY:`, err);
    return WORKLOADS_POLICY;
  }
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (Object.keys(parsed).length === 0) return WORKLOADS_POLICY;
  return parsed as unknown as PolicyArtifact;
}
