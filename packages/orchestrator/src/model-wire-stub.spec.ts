import { describe, test, expect, afterEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { startModelWireStub } from './model-wire-stub.js';
import * as orchestrator from './index.js';

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const KEY = randomBytes(16).toString('hex');

let closeFn: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeFn?.();
  closeFn = undefined;
});

async function start(opts: Parameters<typeof startModelWireStub>[0] = {}) {
  const stub = await startModelWireStub({ expectedKeySha256: sha256(KEY), text: 'OK', ...opts });
  closeFn = stub.close;
  return stub;
}

const anthropicBody = JSON.stringify({ model: 'm', max_tokens: 16000, messages: [{ role: 'user', content: 'hi' }] });

describe('startModelWireStub', () => {
  test('serves /healthz', async () => {
    const stub = await start();
    expect((await fetch(`${stub.url}/healthz`)).status).toBe(200);
  });

  test('answers the Anthropic messages format and records path, auth, model and max_tokens', async () => {
    const stub = await start();
    const res = await fetch(`${stub.url}/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': KEY }, body: anthropicBody,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: expect.any(String), type: 'message', role: 'assistant', model: 'm',
      content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 2 },
    });
    expect(stub.requests).toEqual([{ path: '/v1/messages', auth: 'ok', model: 'm', maxTokens: 16000 }]);
  });

  test('rejects a wrong Anthropic key with a 401 authentication_error', async () => {
    const stub = await start();
    const res = await fetch(`${stub.url}/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'nope' }, body: anthropicBody,
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    expect(stub.requests[0]).toMatchObject({ auth: 'mismatch' });
  });

  test('answers the OpenAI chat-completions format with a bearer key', async () => {
    const stub = await start();
    const res = await fetch(`${stub.url}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: expect.any(String), object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    });
    expect(stub.requests[0]).toMatchObject({ path: '/v1/chat/completions', auth: 'ok', model: 'm' });
  });

  test('records a missing key as missing and never stores the raw key', async () => {
    const stub = await start();
    await fetch(`${stub.url}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: anthropicBody });
    await fetch(`${stub.url}/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': KEY }, body: anthropicBody,
    });
    expect(stub.requests.map((r) => r.auth)).toEqual(['missing', 'ok']);
    expect(JSON.stringify(stub.requests)).not.toContain(KEY);
  });

  test('accepts any non-empty key when no expected hash is configured', async () => {
    const stub = await startModelWireStub({ text: 'OK' });
    closeFn = stub.close;
    await fetch(`${stub.url}/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'whatever' }, body: anthropicBody,
    });
    expect(stub.requests[0]).toMatchObject({ auth: 'ok' });
  });

  describe('delayMs', () => {
    const DELAY = 200;
    // Timers never fire early; 190 ms leaves room for clock rounding only.
    const MIN_ELAPSED_MS = DELAY - 10;

    async function elapsedFor(key: string): Promise<{ status: number; ms: number }> {
      const stub = await start({ delayMs: DELAY });
      const t0 = performance.now();
      const res = await fetch(`${stub.url}/v1/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: anthropicBody,
      });
      await res.text();
      return { status: res.status, ms: performance.now() - t0 };
    }

    test('delays a successful response by at least delayMs', async () => {
      const { status, ms } = await elapsedFor(KEY);
      expect(status).toBe(200);
      expect(ms).toBeGreaterThanOrEqual(MIN_ELAPSED_MS);
    });

    test('delays the 401 response by at least delayMs as well', async () => {
      const { status, ms } = await elapsedFor('nope');
      expect(status).toBe(401);
      expect(ms).toBeGreaterThanOrEqual(MIN_ELAPSED_MS);
    });

    test('does not delay when delayMs is unset', async () => {
      const stub = await start();
      const t0 = performance.now();
      await (await fetch(`${stub.url}/v1/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': KEY }, body: anthropicBody,
      })).text();
      expect(performance.now() - t0).toBeLessThan(MIN_ELAPSED_MS);
    });
  });

  test('is exported from the orchestrator barrel', () => {
    expect(typeof orchestrator.startModelWireStub).toBe('function');
  });
});
