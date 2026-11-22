// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/tools/compress.spec.ts
import { describe, it, expect } from 'vitest';
import { compressOutput } from './compress.js';

const LINE_CAP = 200;
const BYTE_CAP = 40_960;

describe('compressOutput', () => {
  it('returns short output unchanged (ANSI stripped)', () => {
    const input = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
    expect(compressOutput(input)).toBe(input);
  });

  it('strips ANSI escape codes from short output', () => {
    const input = '\x1b[32mgreen\x1b[0m text';
    expect(compressOutput(input)).toBe('green text');
  });

  it('elides middle lines when input exceeds LINE_CAP', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`);
    const input = lines.join('\n');
    const output = compressOutput(input);
    const outLines = output.split('\n');
    // head(100) + marker(1) + tail(100) = 201
    expect(outLines.length).toBe(201);
    expect(outLines[0]).toBe('line 0');
    expect(outLines[99]).toBe('line 99');
    expect(outLines[100]).toContain('lines truncated');
    expect(outLines[101]).toBe('line 200');
    expect(outLines[200]).toBe('line 299');
  });

  it('elidedLines count is correct for 300-line input (300 - 100 - 100 = 100)', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`);
    const output = compressOutput(lines.join('\n'));
    const marker = output.split('\n')[100]!;
    expect(marker).toContain('100 lines truncated');
  });

  it('elidedLines is never negative (Math.max(0,...) guard)', () => {
    // 201-line input: only 1 line elided
    const lines = Array.from({ length: LINE_CAP + 1 }, (_, i) => `line ${i}`);
    const output = compressOutput(lines.join('\n'));
    expect(output).toContain('1 lines truncated');
  });

  it('hard-truncates a single massive line to BYTE_CAP + marker', () => {
    const bigLine = 'x'.repeat(BYTE_CAP + 1024);
    const output = compressOutput(bigLine);
    expect(Buffer.byteLength(output, 'utf8')).toBeLessThanOrEqual(
      BYTE_CAP + '[... byte limit reached]'.length + 1,
    );
    expect(output).toContain('[... byte limit reached]');
  });

  it('preserves exactly LINE_CAP lines unchanged', () => {
    const lines = Array.from({ length: LINE_CAP }, (_, i) => `line ${i}`);
    const input = lines.join('\n');
    expect(compressOutput(input)).toBe(input);
  });
});
