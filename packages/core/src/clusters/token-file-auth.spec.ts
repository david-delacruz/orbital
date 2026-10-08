import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CredentialError, TokenFileAuthenticator } from './token-file-auth.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-token-auth-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const userFor = (p: string) => ({ authProvider: { name: 'orbital-token-file', config: { path: p } } });
const write = (name: string, content: string) => { const p = path.join(dir, name); fs.writeFileSync(p, content); return p; };
const apply = async (auth: TokenFileAuthenticator, p: string) => {
  const opts: { headers?: Record<string, string> } = {};
  await auth.applyAuthentication(userFor(p), opts);
  return opts;
};

describe('TokenFileAuthenticator', () => {
  test('claims only the orbital-token-file provider with a path', () => {
    const auth = new TokenFileAuthenticator();
    expect(auth.isAuthProvider(userFor('/x'))).toBe(true);
    expect(auth.isAuthProvider({ authProvider: { name: 'tokenFile', config: { tokenFile: '/x' } } })).toBe(false);
    expect(auth.isAuthProvider({ authProvider: { name: 'orbital-token-file', config: {} } })).toBe(false);
    expect(auth.isAuthProvider(undefined)).toBe(false);
  });

  test('sets the bearer header from the file and trims a trailing newline', async () => {
    const p = write('token', 'abc.def-ghi_jkl\n');
    const opts = await apply(new TokenFileAuthenticator(), p);
    expect(opts.headers!.Authorization).toBe('Bearer abc.def-ghi_jkl');
  });

  test('keeps headers that were already set', async () => {
    const p = write('token', 'abc.def');
    const opts: { headers?: Record<string, string> } = { headers: { 'X-Keep': '1' } };
    await new TokenFileAuthenticator().applyAuthentication(userFor(p), opts);
    expect(opts.headers).toEqual({ 'X-Keep': '1', Authorization: 'Bearer abc.def' });
  });

  test('a missing file, an empty file and a directory are credential-missing', async () => {
    const auth = new TokenFileAuthenticator();
    for (const p of [path.join(dir, 'nope'), write('empty', ''), write('blank', ' \n\t '), dir]) {
      const err = await apply(auth, p).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CredentialError);
      expect((err as CredentialError).state).toBe('credential-missing');
    }
  });

  test('a token with characters outside the token alphabet is credential-invalid and never echoed', async () => {
    const p = write('token', 'QZX9 en\u0000SECRET');
    const err = (await apply(new TokenFileAuthenticator(), p).catch((e: unknown) => e)) as CredentialError;
    expect(err).toBeInstanceOf(CredentialError);
    expect(err.state).toBe('credential-invalid');
    expect(String(err)).not.toContain('QZX9');
    expect(String(err)).not.toContain('SECRET');
    expect(err.message).not.toContain(p);
  });

  test('an oversized token is credential-invalid', async () => {
    const p = write('token', 'a'.repeat(20_000));
    const err = (await apply(new TokenFileAuthenticator(), p).catch((e: unknown) => e)) as CredentialError;
    expect(err.state).toBe('credential-invalid');
  });

  test('re-reads the file only after 60 s (rotation without restart)', async () => {
    let now = 1_000_000;
    const auth = new TokenFileAuthenticator(() => now);
    const p = write('token', 'old.token');
    expect((await apply(auth, p)).headers!.Authorization).toBe('Bearer old.token');
    fs.writeFileSync(p, 'new.token');
    now += 59_999;
    expect((await apply(auth, p)).headers!.Authorization).toBe('Bearer old.token');
    now += 2;
    expect((await apply(auth, p)).headers!.Authorization).toBe('Bearer new.token');
  });

  test('a rotated-away file is detected after the refresh window, not served from a stale cache forever', async () => {
    let now = 0;
    const auth = new TokenFileAuthenticator(() => now);
    const p = write('token', 'old.token');
    await apply(auth, p);
    fs.rmSync(p);
    now += 60_001;
    await expect(apply(auth, p)).rejects.toMatchObject({ state: 'credential-missing' });
  });

  test('separate paths do not share a cache entry', async () => {
    const auth = new TokenFileAuthenticator(() => 0);
    const a = write('a', 'token.a');
    const b = write('b', 'token.b');
    expect((await apply(auth, a)).headers!.Authorization).toBe('Bearer token.a');
    expect((await apply(auth, b)).headers!.Authorization).toBe('Bearer token.b');
  });
});
