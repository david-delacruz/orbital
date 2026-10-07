import { describe, expect, test } from 'vitest';
import { redactSecrets } from './redact-secrets.js';
import { ATTACK_CASES, EXTRA_CASES, type AttackCase } from './attack-corpus.js';
import { ATTACK_CASES_2, BENIGN_LINES, TS } from './attack-corpus-2.js';

// Generic wrapper: every corpus case runs twice, once bare and once in the production line shape.
// read_pod_logs sends `timestamps: true`, so every real line starts `2026-...Z `. A rule that only
// works on bare lines is not a rule that works on pod logs.
function withTimestamps(input: string): string {
  return input
    .split('\n')
    .map((line, i) => (line === '' ? line : TS(i + 1) + line))
    .join('\n');
}
const alreadyTimestamped = (input: string): boolean => /^\d{4}-\d\d-\d\dT/.test(input);

// Corpus cases that are deliberately NOT fixed (they run under test.fails so the gap stays visible).
const ACCEPTED_GAPS: Record<string, string> = {
  'base64 encoded secret':
    'base64 of "password=..." under a non-secret key (data:) is indistinguishable from any base64 field',
  'key space sep':
    '"password hunter2" (no separator) collides with prose such as "password must be at least 8 characters"',
  'passphrase with spaces colon':
    'multi-word passphrase after a bare colon is indistinguishable from prose ("password: must be at least 12 characters")',
  'jsonrpc params':
    'the secret is a positional array element; only the method name (personal_unlockAccount) marks it, which is application semantics',
  'short pin =':
    '"pin" is not a credential key name (pin=, pin_code= are ordinary identifiers, ports and counters elsewhere)',
  'hunter2 weak key':
    'weak keys (auth=, key=, sig=) need 10+ chars with a digit so auth=ok / key=user42 stay readable',
  'url password 160 chars':
    'URL passwords over the 128-char regex bound: raising it makes adversarial scheme:// floods quadratic',
  'cyrillic lookalike key':
    'homoglyph-disguised key name (Cyrillic "a" in pаssword); key matching is on the visible Latin spelling',
};

function assertCase([, input, mustNot, must]: AttackCase): void {
  const out = redactSecrets(input);
  for (const s of mustNot) expect(out, `leaked ${JSON.stringify(s)}`).not.toContain(s);
  for (const s of must) expect(out, `lost ${JSON.stringify(s)}`).toContain(s);
  expect(redactSecrets(out), 'not idempotent').toBe(out);
  expect(out).not.toContain('[REDACTED:[REDACTED');
  // A complete PEM block collapses to one placeholder (pinned in redact-secrets.spec.ts); every other
  // rule keeps the line count so later lines stay attributable.
  if (!input.includes('PRIVATE KEY')) {
    expect(out.split('\n').length, 'line count changed').toBe(input.split('\n').length);
  }
}

const corpora: Array<[string, AttackCase[]]> = [
  ['corpus 1', [...ATTACK_CASES, ...EXTRA_CASES]],
  ['corpus 2', ATTACK_CASES_2],
];

for (const [label, cases] of corpora) {
  for (const mode of ['bare', 'timestamped'] as const) {
    describe(`${label} (${mode})`, () => {
      for (const c of cases) {
        const [name, input, mustNot, must] = c;
        if (mode === 'timestamped' && alreadyTimestamped(input)) continue;
        const shaped: AttackCase = [name, mode === 'bare' ? input : withTimestamps(input), mustNot, must];
        if (name in ACCEPTED_GAPS) {
          test.fails(`ACCEPTED GAP ${name}: ${ACCEPTED_GAPS[name]}`, () => assertCase(shaped));
        } else {
          test(name, () => assertCase(shaped));
        }
      }
    });
  }
}

// Benign corpus: real-looking log lines that mention secret words without containing a secret.
// They must come back byte-identical, bare and timestamped, and stay a fixed point.
const KNOWN_BENIGN_RESIDUAL = new Set<string>([]);

describe('benign corpus', () => {
  for (const mode of ['bare', 'timestamped'] as const) {
    describe(mode, () => {
      BENIGN_LINES.forEach((line) => {
        if (KNOWN_BENIGN_RESIDUAL.has(line)) return;
        const input = mode === 'bare' ? line : withTimestamps(line);
        test(JSON.stringify(line).slice(0, 90), () => {
          expect(redactSecrets(input)).toBe(input);
        });
      });
    });
  }
});
