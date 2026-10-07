import * as fs from 'node:fs';
import { ORBITAL_TOKEN_AUTH_PROVIDER } from './remote-client-options.js';

/** Why a remote token could not be used. The message is fixed text: it never contains the path or any file
 *  content, so it is safe to log and to surface (ADR 0013 D6). */
export class CredentialError extends Error {
  constructor(readonly state: 'credential-missing' | 'credential-invalid') {
    super(state === 'credential-missing' ? 'remote cluster token is not mounted or is empty' : 'remote cluster token file is not a valid token');
    this.name = 'CredentialError';
  }
}

// A JWT (base64url segments and dots) and nothing else: this rejects control characters, spaces and
// quotes, which could otherwise inject into the Authorization header.
const TOKEN = /^[A-Za-z0-9._~+/=-]+$/;
const MAX_TOKEN_CHARS = 16_384;
const REFRESH_MS = 60_000;

type TokenUser = { authProvider?: { name?: string; config?: { path?: string; [key: string]: unknown } } } | undefined;

/** Registered per remote KubeConfig with kc.addAuthenticator() (ADR 0013 D6). Structural type: core must not
 *  import @kubernetes/client-node. The token is re-read from its file at most every 60 s so a rotated Secret
 *  takes effect without a restart; the cache is per path and never holds anything but the trimmed token. */
export class TokenFileAuthenticator {
  private readonly cache = new Map<string, { token: string; readAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  isAuthProvider(user: TokenUser): boolean {
    return user?.authProvider?.name === ORBITAL_TOKEN_AUTH_PROVIDER && typeof user.authProvider.config?.path === 'string';
  }

  async applyAuthentication(user: TokenUser, opts: { headers?: Record<string, string>; rejectUnauthorized?: boolean }): Promise<void> {
    const path = user?.authProvider?.config?.path;
    if (user?.authProvider?.name !== ORBITAL_TOKEN_AUTH_PROVIDER || typeof path !== 'string') {
      throw new CredentialError('credential-missing');
    }
    const token = this.token(path);
    // client-node only ever sets rejectUnauthorized to false (skipTLSVerify) and otherwise defers to the process-wide
    // NODE_TLS_REJECT_UNAUTHORIZED, which could be flipped at runtime. Pin it on for every request so the CA from
    // ca.crt is enforced whatever the environment says (ADR 0013 D7).
    opts.rejectUnauthorized = true;
    opts.headers ??= {};
    opts.headers.Authorization = `Bearer ${token}`;
  }

  token(path: string): string {
    const hit = this.cache.get(path);
    if (hit && this.now() - hit.readAt < REFRESH_MS) return hit.token;
    this.cache.delete(path); // an expired entry must never be served again, even if the re-read fails
    let raw: string;
    try {
      raw = fs.readFileSync(path, 'utf8');
    } catch {
      // Every read failure (absent, a directory, unreadable) means "no usable token mounted"; the cause is
      // deliberately not carried, because an fs error message contains the path.
      throw new CredentialError('credential-missing');
    }
    const token = raw.trim();
    if (!token) throw new CredentialError('credential-missing');
    if (token.length > MAX_TOKEN_CHARS || !TOKEN.test(token)) throw new CredentialError('credential-invalid');
    this.cache.set(path, { token, readAt: this.now() });
    return token;
  }
}
