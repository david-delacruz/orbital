/** The key that turns the evidence log's plain SHA-256 chain into an HMAC chain, read from
 *  ORBITAL_AUDIT_HMAC_KEY. Every process that opens the log (the orchestrator writes it, the server
 *  verifies it) must see the same value, or the server reports every entry as tampered.
 *
 *  Unset or blank means no key (the default). Surrounding whitespace is dropped because a key mounted
 *  from a file or Secret often carries a trailing newline. */
export const AUDIT_HMAC_KEY_ENV = 'ORBITAL_AUDIT_HMAC_KEY';

export function auditHmacKeyFromEnv(env: Record<string, string | undefined> = process.env): string | undefined {
  const key = env[AUDIT_HMAC_KEY_ENV]?.trim();
  return key ? key : undefined;
}
