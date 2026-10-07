/** The chart renders ORBITAL_REMEDIATION_ENABLED="true"|"false" on both containers
 *  (docs/decisions/0010 D2). Only the exact string `true` enables remediation: absent or any
 *  other value is disabled (fail closed). */
export function isRemediationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ORBITAL_REMEDIATION_ENABLED === 'true';
}
