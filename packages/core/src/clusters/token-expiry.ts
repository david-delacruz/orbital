import * as fs from 'node:fs';

/** The JWT `exp` claim as a Date, or null for anything that is not a well-formed token with a numeric `exp`.
 *  Only the payload is decoded; the signature is never checked (this only feeds a "rotate soon" warning) and
 *  nothing about the token is ever logged or returned except the date. Never throws. */
export function decodeTokenExpiry(token: string): Date | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
    const exp = (payload as Record<string, unknown>).exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) return null;
    const date = new Date(exp * 1000);
    return Number.isNaN(date.getTime()) ? null : date;
  } catch {
    return null; // a malformed payload simply has no readable expiry
  }
}

/** Reads the token file and returns only its expiry. A missing or unreadable file has no expiry. */
export function readTokenExpiry(path: string): Date | null {
  let raw: string;
  try {
    raw = fs.readFileSync(path, 'utf8');
  } catch {
    return null; // absent or unreadable: health reports the credential state separately
  }
  return decodeTokenExpiry(raw.trim());
}
