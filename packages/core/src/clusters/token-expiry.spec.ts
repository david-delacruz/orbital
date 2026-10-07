import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { decodeTokenExpiry, readTokenExpiry } from './token-expiry.js';

const b64url = (s: string) => Buffer.from(s).toString('base64url');
const jwt = (payload: string) => `${b64url('{"alg":"RS256"}')}.${b64url(payload)}.signature`;

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-token-exp-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('decodeTokenExpiry', () => {
  test('reads the exp claim as a Date', () => {
    expect(decodeTokenExpiry(jwt('{"exp":1893456000}'))).toEqual(new Date(1893456000000));
  });

  test.each([
    ['not a jwt', 'abcdef'],
    ['two parts', 'a.b'],
    ['four parts', 'a.b.c.d'],
    ['bad base64 payload', 'a.!!!.c'],
    ['payload is not JSON', jwt('not json')],
    ['payload is not an object', jwt('[1]')],
    ['exp missing', jwt('{"sub":"x"}')],
    ['exp is a string', jwt('{"exp":"1893456000"}')],
    ['exp is NaN-like', jwt('{"exp":null}')],
    ['exp is infinite-like', jwt('{"exp":1e999}')],
    ['empty', ''],
  ])('returns null and never throws: %s', (_label, token) => {
    expect(decodeTokenExpiry(token)).toBeNull();
  });
});

describe('readTokenExpiry', () => {
  test('reads the claim from a token file, trimming the newline', () => {
    const p = path.join(dir, 'token');
    fs.writeFileSync(p, jwt('{"exp":1893456000}') + '\n');
    expect(readTokenExpiry(p)).toEqual(new Date(1893456000000));
  });

  test('returns null for a missing file, a directory and a non-jwt file', () => {
    expect(readTokenExpiry(path.join(dir, 'nope'))).toBeNull();
    expect(readTokenExpiry(dir)).toBeNull();
    const p = path.join(dir, 'plain');
    fs.writeFileSync(p, 'opaque-token');
    expect(readTokenExpiry(p)).toBeNull();
  });
});
