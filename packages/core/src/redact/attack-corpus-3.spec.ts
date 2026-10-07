import { describe, expect, test } from 'vitest';
import { redactSecrets } from './redact-secrets.js';
import type { AttackCase } from './attack-corpus.js';
import { TS } from './attack-corpus-2.js';
import { ATTACK_CASES_3, BENIGN_LINES_3, EXTRA_BENIGN_3, EXTRA_CASES_3 } from './attack-corpus-3.js';

// Same shape as attack-corpus-2.spec.ts: every case bare and in the production line shape (every line
// prefixed with an RFC3339 timestamp, as read_pod_logs sends it).
function withTimestamps(input: string): string {
  return input
    .split('\n')
    .map((line, i) => (line === '' ? line : TS(i + 1) + line))
    .join('\n');
}
const alreadyTimestamped = (input: string): boolean => /^\d{4}-\d\d-\d\dT/.test(input);

// Cases that are deliberately NOT fixed (they run under test.fails so the gap stays visible).
const ACCEPTED_GAPS: Record<string, string> = {};

function assertCase([, input, mustNot, must]: AttackCase): void {
  const out = redactSecrets(input);
  for (const s of mustNot) expect(out, `leaked ${JSON.stringify(s)}`).not.toContain(s);
  for (const s of must) expect(out, `lost ${JSON.stringify(s)}`).toContain(s);
  expect(redactSecrets(out), 'not idempotent').toBe(out);
  expect(out).not.toContain('[REDACTED:[REDACTED');
  // Only a complete PEM block collapses; every other rule keeps the line count.
  if (!input.includes('PRIVATE KEY')) {
    expect(out.split('\n').length, 'line count changed').toBe(input.split('\n').length);
  }
}

const corpora: Array<[string, AttackCase[]]> = [
  ['corpus 3', ATTACK_CASES_3],
  ['corpus 3 extras', EXTRA_CASES_3],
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

// Benign corpus: byte-identical, bare and timestamped, and a fixed point.
const KNOWN_BENIGN_RESIDUAL = new Set<string>([]);

describe('benign corpus 3', () => {
  for (const mode of ['bare', 'timestamped'] as const) {
    describe(mode, () => {
      [...BENIGN_LINES_3, ...EXTRA_BENIGN_3].forEach((line) => {
        if (KNOWN_BENIGN_RESIDUAL.has(line)) return;
        const input = mode === 'bare' ? line : withTimestamps(line);
        test(JSON.stringify(line).slice(0, 90), () => {
          expect(redactSecrets(input)).toBe(input);
        });
      });
    });
  }
});
