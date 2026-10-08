import { test, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, ToolRegistry } from '@orbital/core';
import { triggerRun } from './run.js';
import { fakeLLMClient } from './test-helpers.js';

const MASKED_KEY = 'sk-abc123***xyz';

afterEach(() => vi.restoreAllMocks());

test('a failing investigation never logs or records the raw error (OpenAI 401 bodies echo a masked key)', async () => {
  const filePath = path.join(os.tmpdir(), `orch-run-errlog-${Date.now()}-${Math.random()}.jsonl`);
  const store = new JsonlAuditStore(filePath);
  const logged: unknown[][] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { logged.push(args); });
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args); });
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { logged.push(args); });

  const err = Object.assign(new Error(`401 Incorrect API key provided: ${MASKED_KEY}. You can find your API key at https://platform.openai.com`), {
    name: 'AuthenticationError',
    body: { error: { message: `Incorrect API key provided: ${MASKED_KEY}` } },
  });
  try {
    const result = await triggerRun({
      namespace: 'ns', store, registry: new ToolRegistry(),
      orbit: { kind: 'fake', investigationKinds: ['kind-a'], runInvestigation: async () => { throw err; } },
      triageClient: fakeLLMClient(), verdictClient: fakeLLMClient(),
    });
    const everything = JSON.stringify(logged, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack, body: (v as { body?: unknown }).body } : v))
      + JSON.stringify(result) + fs.readFileSync(filePath, 'utf8');
    expect(everything).not.toContain('sk-abc123');
    expect(everything).not.toContain('***xyz');
    const errorLine = logged.map((a) => a.map(String).join(' ')).find((l) => l.includes('did not complete'));
    expect(errorLine).toContain('AuthenticationError');
    expect(errorLine).toContain('the model provider rejected the credentials');
    expect(logged.flat().some((a) => a instanceof Error)).toBe(false);
  } finally {
    fs.rmSync(filePath, { force: true });
    fs.rmSync(`${filePath}.lock`, { force: true });
  }
});
