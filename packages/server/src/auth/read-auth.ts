import { createHash, timingSafeEqual } from 'node:crypto';

// Pure helpers for the opt-in read auth (ADR 0015). No I/O: the Express edge lives in read-auth.middleware.ts.

export const MIN_BASIC_PASSWORD_LENGTH = 16;

/** `res.locals` key stamped by ReadAuthMiddleware with the credential that authenticated the request ('basic' | 'token'). */
export const AUTH_LOCAL = 'orbitalAuth';

export interface BasicPair {
  username: string;
  password: string;
}

export type ReadAuthConfig =
  | { enabled: false }
  | { enabled: true; misconfigured: 'password_too_short' | 'no_credentials_configured' }
  | { enabled: true; basic?: BasicPair; token?: string; misconfigured?: undefined };

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Constant-time equality over fixed-length SHA-256 digests. */
function digestEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/** RFC 7617: scheme is case-insensitive; the decoded value splits on the FIRST colon only. */
export function parseBasicAuthorization(header: string | undefined): BasicPair | null {
  if (typeof header !== 'string') return null;
  const match = /^basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header.trim());
  if (!match) return null;
  const decoded = Buffer.from(match[1]!, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return null;
  return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

/** No early return: username and password are both compared on every call, so a wrong username costs the same as a wrong password. */
export function checkCredentials(supplied: BasicPair | null, expected: BasicPair): boolean {
  const userOk = digestEqual(supplied?.username ?? '', expected.username);
  const passOk = digestEqual(supplied?.password ?? '', expected.password);
  const present = supplied !== null && supplied.username !== '' && expected.username !== '';
  return userOk && passOk && present;
}

export function checkToken(supplied: string | undefined, expected: string | undefined): boolean {
  const ok = digestEqual(typeof supplied === 'string' ? supplied : '', expected ?? '');
  return ok && typeof supplied === 'string' && supplied !== '' && !!expected;
}

export interface OriginHeaders {
  origin?: string;
  host?: string;
  secFetchSite?: string;
}

/**
 * CSRF guard for Basic-authenticated mutations (OD-1a). Browsers always send `Origin` on a cross-origin POST and
 * `Sec-Fetch-Site` on modern engines, so a request carrying neither did not come from a cross-site page.
 */
export function isSameOrigin(h: OriginHeaders): boolean {
  const { origin, host, secFetchSite } = h;
  if (origin !== undefined && typeof origin !== 'string') return false;
  if (host !== undefined && typeof host !== 'string') return false;
  if (secFetchSite !== undefined && typeof secFetchSite !== 'string') return false;
  if (secFetchSite === 'same-origin') return true;
  if (origin !== undefined) {
    try {
      return !!host && new URL(origin).host.toLowerCase() === host.toLowerCase();
    } catch {
      return false; // "null" or malformed: not our origin
    }
  }
  return secFetchSite === undefined;
}

/** The shared X-Orbital-Auth token, trimmed like the Basic secrets (a mounted Secret often ends in a newline). One
 *  helper for read auth AND MutationAuthGuard, so a token that passes one never fails the other. */
export function apiAuthTokenFromEnv(env: Record<string, string | undefined>): string | undefined {
  return env.ORBITAL_API_AUTH_TOKEN?.trim() || undefined;
}

export function readAuthConfigFromEnv(env: Record<string, string | undefined>): ReadAuthConfig {
  if (env.ORBITAL_READ_AUTH !== 'on') return { enabled: false };
  const username = env.ORBITAL_READ_AUTH_USERNAME?.trim();
  const password = env.ORBITAL_READ_AUTH_PASSWORD?.trim();
  const token = apiAuthTokenFromEnv(env);
  const hasBasic = !!username && !!password;
  if (hasBasic && password.length < MIN_BASIC_PASSWORD_LENGTH) return { enabled: true, misconfigured: 'password_too_short' };
  if (!hasBasic && !token) return { enabled: true, misconfigured: 'no_credentials_configured' };
  return {
    enabled: true,
    ...(hasBasic ? { basic: { username, password } } : {}),
    ...(token ? { token } : {}),
  };
}
