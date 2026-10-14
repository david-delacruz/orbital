import { describe, test, expect } from 'vitest';
import {
  parseBasicAuthorization,
  checkCredentials,
  checkToken,
  isSameOrigin,
  readAuthConfigFromEnv,
  apiAuthTokenFromEnv,
} from './read-auth.js';

const basic = (userpass: string, scheme = 'Basic') => `${scheme} ${Buffer.from(userpass).toString('base64')}`;

describe('parseBasicAuthorization', () => {
  test('parses user:pass', () => {
    expect(parseBasicAuthorization(basic('alice:secret'))).toEqual({ username: 'alice', password: 'secret' });
  });
  test('splits on the FIRST colon only (password may contain colons)', () => {
    expect(parseBasicAuthorization(basic('alice:pa:ss:word'))).toEqual({ username: 'alice', password: 'pa:ss:word' });
  });
  test('scheme is case-insensitive (RFC 7617)', () => {
    expect(parseBasicAuthorization(basic('a:b', 'basic'))).toEqual({ username: 'a', password: 'b' });
    expect(parseBasicAuthorization(basic('a:b', 'BASIC'))).toEqual({ username: 'a', password: 'b' });
  });
  test('empty username is parsed (and rejected later by the credential check)', () => {
    expect(parseBasicAuthorization(basic(':pw'))).toEqual({ username: '', password: 'pw' });
  });
  test.each([
    ['undefined', undefined],
    ['empty string', ''],
    ['Bearer scheme', 'Bearer abc'],
    ['no colon in decoded value', basic('nocolon')],
    ['invalid base64', 'Basic !!!not-base64!!!'],
    ['no credentials after scheme', 'Basic'],
    ['array (duplicate headers)', [basic('a:b'), basic('a:b')] as unknown as string],
  ])('returns null for %s', (_label, header) => {
    expect(parseBasicAuthorization(header as string | undefined)).toBeNull();
  });
  test('utf-8 credentials round-trip', () => {
    expect(parseBasicAuthorization(basic('usuario:contraseña-ñ'))).toEqual({ username: 'usuario', password: 'contraseña-ñ' });
  });
});

describe('checkCredentials', () => {
  const expected = { username: 'orbital', password: 'a-very-long-password' };
  test('accepts the exact pair', () => {
    expect(checkCredentials({ username: 'orbital', password: 'a-very-long-password' }, expected)).toBe(true);
  });
  test('rejects wrong password, wrong username, both wrong', () => {
    expect(checkCredentials({ username: 'orbital', password: 'nope' }, expected)).toBe(false);
    expect(checkCredentials({ username: 'other', password: 'a-very-long-password' }, expected)).toBe(false);
    expect(checkCredentials({ username: 'other', password: 'nope' }, expected)).toBe(false);
  });
  test('rejects a null supplied pair', () => {
    expect(checkCredentials(null, expected)).toBe(false);
  });
  test('rejects an empty username even when expected is also empty (never matches blank)', () => {
    expect(checkCredentials({ username: '', password: 'x' }, { username: '', password: 'x' })).toBe(false);
  });
});

describe('checkToken', () => {
  test('accepts equal token, rejects different / non-string / missing', () => {
    expect(checkToken('tok', 'tok')).toBe(true);
    expect(checkToken('tox', 'tok')).toBe(false);
    expect(checkToken(undefined, 'tok')).toBe(false);
    expect(checkToken(['tok'] as unknown as string, 'tok')).toBe(false);
    expect(checkToken('tok', undefined)).toBe(false);
    expect(checkToken('', '')).toBe(false);
  });
});

describe('isSameOrigin', () => {
  test('Origin host:port equals Host -> true', () => {
    expect(isSameOrigin({ origin: 'https://orbital.example.com', host: 'orbital.example.com' })).toBe(true);
    expect(isSameOrigin({ origin: 'http://localhost:8080', host: 'localhost:8080' })).toBe(true);
  });
  test('Origin host differs or port differs -> false', () => {
    expect(isSameOrigin({ origin: 'https://evil.example', host: 'orbital.example.com' })).toBe(false);
    expect(isSameOrigin({ origin: 'http://localhost:9999', host: 'localhost:8080' })).toBe(false);
  });
  test('Origin: null -> false', () => {
    expect(isSameOrigin({ origin: 'null', host: 'orbital.example.com' })).toBe(false);
  });
  test('malformed Origin -> false', () => {
    expect(isSameOrigin({ origin: 'not a url', host: 'orbital.example.com' })).toBe(false);
  });
  test('Sec-Fetch-Site same-origin -> true; cross-site / same-site without Origin -> false', () => {
    expect(isSameOrigin({ secFetchSite: 'same-origin', host: 'h' })).toBe(true);
    expect(isSameOrigin({ secFetchSite: 'cross-site', host: 'h' })).toBe(false);
    expect(isSameOrigin({ secFetchSite: 'same-site', host: 'h' })).toBe(false);
  });
  test('neither Origin nor Sec-Fetch-Site (non-browser client) -> true', () => {
    expect(isSameOrigin({ host: 'h' })).toBe(true);
  });
  test('array-valued headers -> false', () => {
    expect(isSameOrigin({ origin: ['https://h'] as unknown as string, host: 'h' })).toBe(false);
  });
});

describe('readAuthConfigFromEnv', () => {
  const PW = 'p'.repeat(16);
  test('unset or off -> disabled', () => {
    expect(readAuthConfigFromEnv({})).toEqual({ enabled: false });
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'off' })).toEqual({ enabled: false });
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'ON?' })).toEqual({ enabled: false });
  });
  test('on with a Basic pair -> basic configured', () => {
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'u', ORBITAL_READ_AUTH_PASSWORD: PW })).toEqual({
      enabled: true, basic: { username: 'u', password: PW },
    });
  });
  test('on with only a token -> token configured (SSO proxy)', () => {
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_API_AUTH_TOKEN: 'tok' })).toEqual({ enabled: true, token: 'tok' });
  });
  test('on with both -> both', () => {
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'u', ORBITAL_READ_AUTH_PASSWORD: PW, ORBITAL_API_AUTH_TOKEN: 'tok' })).toEqual({
      enabled: true, basic: { username: 'u', password: PW }, token: 'tok',
    });
  });
  test('secrets are trimmed of trailing newlines', () => {
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'u\n', ORBITAL_READ_AUTH_PASSWORD: `${PW}\n`, ORBITAL_API_AUTH_TOKEN: 'tok\n' })).toEqual({
      enabled: true, basic: { username: 'u', password: PW }, token: 'tok',
    });
  });
  test('password of 15 chars -> misconfigured password_too_short', () => {
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'u', ORBITAL_READ_AUTH_PASSWORD: 'p'.repeat(15) })).toEqual({
      enabled: true, misconfigured: 'password_too_short',
    });
  });
  test('short password stays misconfigured even when a token exists (fail closed)', () => {
    const cfg = readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'u', ORBITAL_READ_AUTH_PASSWORD: 'short', ORBITAL_API_AUTH_TOKEN: 'tok' });
    expect(cfg).toEqual({ enabled: true, misconfigured: 'password_too_short' });
  });
  test('on with nothing -> misconfigured no_credentials_configured', () => {
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on' })).toEqual({ enabled: true, misconfigured: 'no_credentials_configured' });
  });
  test('username without password (or vice versa) is not a Basic pair', () => {
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_USERNAME: 'u' })).toEqual({ enabled: true, misconfigured: 'no_credentials_configured' });
    expect(readAuthConfigFromEnv({ ORBITAL_READ_AUTH: 'on', ORBITAL_READ_AUTH_PASSWORD: PW })).toEqual({ enabled: true, misconfigured: 'no_credentials_configured' });
  });
});

describe('apiAuthTokenFromEnv', () => {
  test('trims trailing newlines/whitespace; unset, empty or blank -> undefined', () => {
    expect(apiAuthTokenFromEnv({ ORBITAL_API_AUTH_TOKEN: 'tok\n' })).toBe('tok');
    expect(apiAuthTokenFromEnv({ ORBITAL_API_AUTH_TOKEN: 'tok' })).toBe('tok');
    expect(apiAuthTokenFromEnv({ ORBITAL_API_AUTH_TOKEN: ' \n' })).toBeUndefined();
    expect(apiAuthTokenFromEnv({})).toBeUndefined();
  });
});
