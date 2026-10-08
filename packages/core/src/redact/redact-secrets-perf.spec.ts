import { describe, expect, test } from 'vitest';
import { redactSecrets } from './redact-secrets.js';

// Third review: trimClosers re-counted brackets for every stripped closer (quadratic), so a 1 MiB
// log of `password=}}}}...` took 6.5 s. Bracket-heavy values must stay linear in the input size.
const T = '2026-10-07T10:00:00.000000000Z ';
const MiB = 1 << 20;
const lines = (make: () => string, count: number): string =>
  Array.from({ length: count }, () => T + make()).join('\n') + '\n';

function ms(input: string): number {
  const t0 = performance.now();
  redactSecrets(input);
  return performance.now() - t0;
}

// Wall-clock proof that is stable on a busy machine: the best of three runs.
const best = (input: string): number => Math.min(ms(input), ms(input), ms(input));

const SHAPES: Array<[string, (bytes: number) => string]> = [
  ['closers', (bytes) => lines(() => 'password=' + '}'.repeat(4000), Math.ceil(bytes / 4040))],
  ['square closers', (bytes) => lines(() => 'password=' + ']'.repeat(4000), Math.ceil(bytes / 4040))],
  ['openers', (bytes) => lines(() => 'password=' + '{['.repeat(2000), Math.ceil(bytes / 4040))],
  ['mixed unbalanced', (bytes) => lines(() => 'password={' + ']'.repeat(3990), Math.ceil(bytes / 4040))],
  ['alternating closers', (bytes) => lines(() => 'password=a' + '}]'.repeat(2000), Math.ceil(bytes / 4040))],
  ['balanced then closers', (bytes) => lines(() => 'password=' + '{}'.repeat(1000) + '}'.repeat(1990), Math.ceil(bytes / 4040))],
];

describe('bracket-shaped values stay linear', () => {
  for (const [name, make] of SHAPES) {
    test(`${name}: 1 MiB under 1 s`, () => {
      expect(best(make(MiB))).toBeLessThan(1000);
    });
    test(`${name}: 10 MiB under 1 s`, () => {
      expect(ms(make(10 * MiB))).toBeLessThan(1000);
    });
    test(`${name}: 4x the input costs well under 16x the time`, () => {
      const small = Math.max(best(make(MiB)), 5);
      const big = best(make(4 * MiB));
      expect(big / small, `1 MiB ${small.toFixed(0)} ms vs 4 MiB ${big.toFixed(0)} ms`).toBeLessThan(12);
    });
  }

  // Shapes added with the name/value pass, URL query scan, call-argument and PEM first-line rules.
  const NEW_RULE_SHAPES: Array<[string, string]> = [
    ['name=A_PASSWORD value=x pairs', 'name=A_PASSWORD value=x '.repeat((10 * MiB) / 24)],
    ['name keys without a value', 'name=a '.repeat((10 * MiB) / 7)],
    ['json name/value pairs', '{"key":"a_token","value":"v1"},'.repeat((10 * MiB) / 31)],
    ['url query credentials', 'auth=https://h/?' + 'token=ab12cd34ef&'.repeat((10 * MiB) / 17)],
    ['env() call defaults', "password=env('A_B','x1y2z3'),".repeat((10 * MiB) / 31)],
    ['value wrappers', 'password={"value":'.repeat((10 * MiB) / 18)],
    ['BEGIN marker plus short body lines', ('-----BEGIN PRIVATE KEY-----\n' + 'ab\n'.repeat(900)).repeat((10 * MiB) / 2728)],
    ['var_dump strings', '["password"]=>\nstring(5) "ab12c"\n'.repeat((10 * MiB) / 33)],
  ];
  for (const [name, input] of NEW_RULE_SHAPES) {
    test(`10 MiB of ${name} under 1 s`, () => {
      expect(ms(input)).toBeLessThan(1000);
    });
  }

  test('trailing closers the value did not open are still stripped', () => {
    expect(redactSecrets('{"password":123456}}')).toBe('{"password":[REDACTED:secret]}}');
    expect(redactSecrets('password=a}}')).toBe('password=[REDACTED:secret]}}');
    expect(redactSecrets('password=a{b}}')).toBe('password=[REDACTED:secret]}');
    expect(redactSecrets('password=a[b]]}')).toBe('password=[REDACTED:secret]]}');
  });
});
