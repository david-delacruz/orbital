// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/tools/compress.ts
const LINE_CAP = 200;
const BYTE_CAP = 40_960;
const HEAD_LINES = 100;
const TAIL_LINES = 100;

const ANSI_RE = /\x1b\[[0-9;]*m/g;

/**
 * Bounds bashTool output to LINE_CAP lines / BYTE_CAP bytes.
 * Strips ANSI escape codes, elides the middle with a marker on overflow,
 * and hard-truncates via Buffer.subarray on extreme single-line inputs.
 */
export function compressOutput(raw: string): string {
  const stripped = raw.replace(ANSI_RE, '');

  const bytes = Buffer.byteLength(stripped, 'utf8');
  const lines = stripped.split('\n');

  if (lines.length <= LINE_CAP && bytes <= BYTE_CAP) {
    return stripped;
  }

  let result: string;

  if (lines.length > LINE_CAP) {
    const head = lines.slice(0, HEAD_LINES);
    const tail = lines.slice(-TAIL_LINES);
    const elidedLines = Math.max(0, lines.length - HEAD_LINES - TAIL_LINES);
    const totalBytes = Buffer.byteLength(raw, 'utf8');
    const marker = `[... ${elidedLines} lines truncated (total: ${totalBytes} bytes) ...]`;
    result = [...head, marker, ...tail].join('\n');
  } else {
    result = stripped;
  }

  if (Buffer.byteLength(result, 'utf8') > BYTE_CAP) {
    result =
      Buffer.from(result, 'utf8').subarray(0, BYTE_CAP).toString('utf8') +
      '\n[... byte limit reached]';
  }

  return result;
}
