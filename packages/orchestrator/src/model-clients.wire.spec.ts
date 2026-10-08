import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { readModelConfig } from './model-config.js';
import { buildModelClients } from './model-clients.js';
import { startModelWireStub, type ModelWireStubHandle } from './model-wire-stub.js';
import { classifyFailure } from './failure-cause.js';

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const KEY = 'sk-ant-test-' + randomBytes(8).toString('hex');
const msgs = [{ role: 'user' as const, content: 'x' }];

let stub: ModelWireStubHandle;
let logged: string[];

function captureConsole(): void {
  logged = [];
  for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
  }
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(() => { throw new Error('expected chat() to reject'); }, (e: unknown) => e);
}

beforeEach(async () => {
  stub = await startModelWireStub({ expectedKeySha256: sha256(KEY), text: 'OK' });
  vi.stubEnv('ANTHROPIC_BASE_URL', stub.url);
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  captureConsole();
});

afterEach(async () => {
  expect(logged.join('\n')).not.toContain(KEY);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await stub.close();
});

describe('real agent-llm clients against the wire stub', () => {
  test('S1 anthropic golden path: native Messages API, x-api-key, configured models, max_tokens floor', async () => {
    const { verdictClient, triageClient } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: KEY }));
    const res = await verdictClient.chat({ messages: msgs, maxTokens: 4096 });
    expect(res.content).toEqual([{ type: 'text', text: 'OK' }]);
    expect(stub.requests[0]).toMatchObject({ path: '/v1/messages', auth: 'ok', model: 'claude-sonnet-5-5', maxTokens: 16000 });
    await triageClient.chat({ messages: msgs });
    expect(stub.requests[1]).toMatchObject({ path: '/v1/messages', auth: 'ok', model: 'claude-haiku-5-5', maxTokens: 16000 });
  });

  test('S2 openai-compatible golden path: chat completions with a bearer key, max_tokens floor', async () => {
    const { verdictClient } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_BASE_URL: `${stub.url}/v1`, ORBITAL_MODEL_BYO_API_KEY: KEY }));
    const res = await verdictClient.chat({ messages: msgs });
    expect(res.content).toEqual([{ type: 'text', text: 'OK' }]);
    expect(stub.requests[0]).toMatchObject({ path: '/v1/chat/completions', auth: 'ok', model: 'byo-verdict', maxTokens: 16000 });
    await verdictClient.chat({ messages: msgs, maxTokens: 4096 });
    expect(stub.requests[1]).toMatchObject({ maxTokens: 16000 });
    await verdictClient.chat({ messages: msgs, maxTokens: 20000 });
    expect(stub.requests[2]).toMatchObject({ maxTokens: 20000 });
  });

  test('S2b local tier request without maxTokens goes out with max_tokens 16000', async () => {
    const { triageClient } = buildModelClients(readModelConfig({
      ORBITAL_MODEL_BYO_BASE_URL: `${stub.url}/v1`, ORBITAL_MODEL_BYO_API_KEY: KEY,
      ORBITAL_MODEL_LOCAL_BASE_URL: `${stub.url}/v1`, ORBITAL_MODEL_LOCAL_MODEL: 'local-m', ORBITAL_MODEL_LOCAL_API_KEY: KEY,
    }));
    await triageClient.chat({ messages: msgs });
    expect(stub.requests[0]).toMatchObject({ path: '/v1/chat/completions', auth: 'ok', model: 'local-m', maxTokens: 16000 });
  });

  test.each([
    ['anthropic', {}],
    ['openai-compatible', { ORBITAL_MODEL_BYO_BASE_URL: 'PLACEHOLDER' }],
  ])('S3 %s: a rejected key is classified as a credentials problem', async (provider, extra) => {
    const other = await startModelWireStub({ expectedKeySha256: sha256('other'), text: 'OK' });
    try {
      vi.stubEnv('ANTHROPIC_BASE_URL', other.url);
      const env = {
        ORBITAL_MODEL_BYO_PROVIDER: provider, ORBITAL_MODEL_BYO_API_KEY: KEY,
        ...(provider === 'openai-compatible' ? { ORBITAL_MODEL_BYO_BASE_URL: `${other.url}/v1` } : extra),
      };
      const { verdictClient } = buildModelClients(readModelConfig(env));
      const err = await rejection(verdictClient.chat({ messages: msgs }));
      expect(classifyFailure(err)).toBe('the model provider rejected the credentials');
      expect(other.requests[0]).toMatchObject({ auth: 'mismatch' });
    } finally {
      await other.close();
    }
  });

  test('S4 a closed port is classified as unreachable', { timeout: 30_000 }, async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9');
    const { verdictClient } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: KEY }));
    const err = await rejection(verdictClient.chat({ messages: msgs }));
    expect(classifyFailure(err)).toBe('the model endpoint is unreachable');
  });

  test('S5 a placeholder key makes zero outbound requests and names the missing key', async () => {
    const { verdictClient, triageClient } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: 'stub' }));
    for (const client of [verdictClient, triageClient]) {
      const err = await rejection(client.chat({ messages: msgs }));
      expect(classifyFailure(err)).toBe('no model API key is configured (set models.byo.existingSecret or models.byo.apiKey)');
    }
    expect(stub.requests).toEqual([]);
  });
});
