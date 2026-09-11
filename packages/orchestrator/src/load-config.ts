import * as fs from 'node:fs';
import { PolicyArtifactSchema, type PolicyArtifact } from '@orbital/core';
import { WORKLOADS_POLICY } from '@orbital/orbit-workloads';
import { NETWORK_POLICY } from '@orbital/orbit-network';
import { IDENTITY_POLICY } from '@orbital/orbit-identity';
import { POSTURE_POLICY } from '@orbital/orbit-posture';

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
  // Validate at the load boundary — see PolicyArtifactSchema's doc comment for why an
  // unchecked cast here is a silent, fail-closed-forever security bug, not just a type gap.
  return PolicyArtifactSchema.parse(parsed) as PolicyArtifact;
}

/** Phase 3 (network orbit): identical body to loadPolicyArtifact() above, but falling back to
 *  NETWORK_POLICY instead of WORKLOADS_POLICY. A copy-paste, not a refactor of the existing
 *  exported function above -- loadPolicyArtifact()'s existing signature/tests must not change,
 *  since it hardcodes WORKLOADS_POLICY as its fallback and cannot be reused unchanged here. */
export function loadNetworkPolicyArtifact(policyPath: string | undefined): PolicyArtifact {
  if (!policyPath) return NETWORK_POLICY;
  let raw: string;
  try {
    raw = fs.readFileSync(policyPath, 'utf8');
  } catch (err) {
    console.warn(`[orchestrator] network policy file "${policyPath}" not readable, falling back to NETWORK_POLICY:`, err);
    return NETWORK_POLICY;
  }
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (Object.keys(parsed).length === 0) return NETWORK_POLICY;
  // Validate at the load boundary — see PolicyArtifactSchema's doc comment for why an
  // unchecked cast here is a silent, fail-closed-forever security bug, not just a type gap.
  return PolicyArtifactSchema.parse(parsed) as PolicyArtifact;
}

/** Phase 3 (identity orbit): identical body to loadNetworkPolicyArtifact() above, but falling
 *  back to IDENTITY_POLICY instead of NETWORK_POLICY. A 3rd copy-paste, matching the
 *  already-established 2-copy pattern -- not a new convention. */
export function loadIdentityPolicyArtifact(policyPath: string | undefined): PolicyArtifact {
  if (!policyPath) return IDENTITY_POLICY;
  let raw: string;
  try {
    raw = fs.readFileSync(policyPath, 'utf8');
  } catch (err) {
    console.warn(`[orchestrator] identity policy file "${policyPath}" not readable, falling back to IDENTITY_POLICY:`, err);
    return IDENTITY_POLICY;
  }
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (Object.keys(parsed).length === 0) return IDENTITY_POLICY;
  // Validate at the load boundary — see PolicyArtifactSchema's doc comment for why an
  // unchecked cast here is a silent, fail-closed-forever security bug, not just a type gap.
  return PolicyArtifactSchema.parse(parsed) as PolicyArtifact;
}

/** Phase 3 (posture orbit): identical body to loadIdentityPolicyArtifact() above, but falling
 *  back to POSTURE_POLICY instead of IDENTITY_POLICY. A 4th copy-paste, matching the
 *  already-established 3-copy pattern -- not a new convention. */
export function loadPosturePolicyArtifact(policyPath: string | undefined): PolicyArtifact {
  if (!policyPath) return POSTURE_POLICY;
  let raw: string;
  try {
    raw = fs.readFileSync(policyPath, 'utf8');
  } catch (err) {
    console.warn(`[orchestrator] posture policy file "${policyPath}" not readable, falling back to POSTURE_POLICY:`, err);
    return POSTURE_POLICY;
  }
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (Object.keys(parsed).length === 0) return POSTURE_POLICY;
  // Validate at the load boundary — see PolicyArtifactSchema's doc comment for why an
  // unchecked cast here is a silent, fail-closed-forever security bug, not just a type gap.
  return PolicyArtifactSchema.parse(parsed) as PolicyArtifact;
}

/**
 * Reads a numeric env var, mirroring `requiredEnv()`'s "throw a clear message" pattern for
 * string vars. Returns `defaultValue` (possibly `undefined`) when the var is unset or empty;
 * throws when it's set but not a valid number, instead of silently producing `NaN` that would
 * propagate into `RunConfig`/`startScheduler` and only surface as confusing downstream behavior.
 */
export function optionalNumericEnv(name: string, defaultValue: number): number;
export function optionalNumericEnv(name: string): number | undefined;
export function optionalNumericEnv(name: string, defaultValue?: number): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) {
    throw new Error(`invalid numeric env var: ${name}="${raw}"`);
  }
  return parsed;
}
