import { describe, test, expect, vi } from 'vitest';
import type { LLMClient, ChatRequest, ChatResponse, LLMProvider } from '@ai-craft/agent-llm';
import { LocalModelUnavailableError, ModelOutputTruncatedError } from '@orbital/core';
import { readModelConfig } from './model-config.js';
import { buildModelClients, buildAgentModelClients, ModelNotConfiguredError, MIN_MAX_TOKENS, type ModelClientFactories } from './model-clients.js';
import { classifyFailure } from './failure-cause.js';
import * as orchestrator from './index.js';

interface Opts { apiKey?: string; baseUrl?: string; model: string; tier: 'routine' | 'architect'; credentialsPath?: string }
interface Call { model: string; baseUrl?: string; req: ChatRequest }

/** Fake factory: records constructor opts, records every chat() request, and can be told to throw
 *  for a given base URL (to simulate a down local endpoint). */
function makeFactories(downBaseUrl?: string) {
  const anthropic = vi.fn<(o: Opts) => LLMClient>();
  const openai = vi.fn<(o: Opts) => LLMClient>();
  const calls: Call[] = [];
  const build = (provider: LLMProvider, factory: typeof anthropic) => (opts: Opts): LLMClient => {
    factory(opts);
    const client: LLMClient = {
      provider, auth: 'api-key', model: { id: opts.model, tier: opts.tier },
      with(o) { return build(provider, factory)({ ...opts, model: o.model ?? opts.model, tier: o.tier ?? opts.tier }); },
      async chat(req: ChatRequest): Promise<ChatResponse> {
        calls.push({ model: opts.model, baseUrl: opts.baseUrl, req });
        if (opts.model === 'truncating') return { content: [{ type: 'text', text: '{"a' }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'max_tokens' };
        if (downBaseUrl !== undefined && opts.baseUrl === downBaseUrl) throw new Error('ECONNREFUSED');
        return { content: [{ type: 'text', text: `from ${opts.model}` }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' };
      },
      async *stream() { yield { type: 'stop', stopReason: 'end_turn' }; },
      cacheControl(block) { return block; },
    };
    return client;
  };
  const factories = {
    anthropic: build('anthropic', anthropic),
    openai: build('openai', openai),
  } as unknown as ModelClientFactories;
  return { factories, anthropic, openai, calls };
}

const msg = [{ role: 'user' as const, content: 'x' }];

describe('buildModelClients', () => {
  test('anthropic + key set builds anthropic clients only, with default verdict/triage models and no credentials file', () => {
    const f = makeFactories();
    const { verdictClient, triageClient } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: 'sk' }), f.factories);
    expect(f.anthropic).toHaveBeenCalledWith({ apiKey: 'sk', model: 'claude-sonnet-5-5', tier: 'routine' });
    expect(f.anthropic.mock.calls.every(([o]) => o.credentialsPath === undefined && (o.apiKey ?? '').trim().length > 0)).toBe(true);
    expect(verdictClient.model.id).toBe('claude-sonnet-5-5');
    expect(triageClient.model.id).toBe('claude-haiku-5-5');
    expect(f.openai).not.toHaveBeenCalled();
  });

  test('anthropic clients send at least 16000 max tokens, and keep a larger caller value', async () => {
    const f = makeFactories();
    const { verdictClient, triageClient } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: 'sk' }), f.factories);
    await verdictClient.chat({ messages: msg, maxTokens: 4096 });
    await triageClient.chat({ messages: msg });
    await verdictClient.chat({ messages: msg, maxTokens: 20000 });
    expect(f.calls.map((c) => c.req.maxTokens)).toEqual([16000, 16000, 20000]);
  });

  describe.each([
    ['anthropic', {}],
    ['openai', { ORBITAL_MODEL_BYO_MODEL: 'gpt-x' }],
  ])('PP1: provider %s never calls out without a real key', (provider, extra) => {
    test.each(['', ' ', 'stub', '\n'])('key %j -> ModelNotConfiguredError, factories untouched', async (key) => {
      const f = makeFactories();
      const { verdictClient, triageClient } = buildModelClients(
        readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: provider, ORBITAL_MODEL_BYO_API_KEY: key, ...extra }), f.factories);
      for (const client of [verdictClient, triageClient, verdictClient.with({ model: 'other' })]) {
        const err = await client.chat({ messages: msg }).then(() => undefined, (e: unknown) => e);
        expect(err).toBeInstanceOf(ModelNotConfiguredError);
        expect((err as Error).name).toBe('ModelNotConfiguredError');
        expect(classifyFailure(err)).toBe('no model API key is configured (set models.byo.existingSecret or models.byo.apiKey)');
      }
      expect(f.anthropic).not.toHaveBeenCalled();
      expect(f.openai).not.toHaveBeenCalled();
    });
  });

  test('openai-compatible passes baseUrl, allows an empty key and floors max tokens at 16000', async () => {
    const f = makeFactories();
    const { verdictClient } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1', ORBITAL_MODEL_BYO_API_KEY: '' }), f.factories);
    expect(f.openai).toHaveBeenCalledWith({ apiKey: '', baseUrl: 'http://litellm:4000/v1', model: 'byo-verdict', tier: 'routine' });
    await verdictClient.chat({ messages: msg });
    await verdictClient.chat({ messages: msg, maxTokens: 4096 });
    await verdictClient.chat({ messages: msg, maxTokens: 20000 });
    await verdictClient.with({ model: 'other' }).chat({ messages: msg, maxTokens: 4096 });
    expect(f.calls.map((c) => c.req.maxTokens)).toEqual([16000, 16000, 20000, 16000]);
  });

  test('the openai BYO client and the local tier floor max tokens too', async () => {
    const f = makeFactories();
    const o = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'openai', ORBITAL_MODEL_BYO_MODEL: 'gpt-x', ORBITAL_MODEL_BYO_API_KEY: 'sk' }), f.factories);
    await o.verdictClient.chat({ messages: msg, maxTokens: 4096 });
    expect(f.calls.map((c) => c.req.maxTokens)).toEqual([16000]);

    const g = makeFactories();
    const { triageClient } = buildModelClients(readModelConfig({
      ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1', ORBITAL_MODEL_BYO_API_KEY: 'sk',
      ORBITAL_MODEL_LOCAL_BASE_URL: 'http://vllm:8080/v1', ORBITAL_MODEL_LOCAL_MODEL: 'qwen',
    }), g.factories);
    await triageClient.chat({ messages: msg });
    await triageClient.chat({ messages: msg, maxTokens: 20000 });
    expect(g.calls.map((c) => [c.baseUrl, c.req.maxTokens])).toEqual([['http://vllm:8080/v1', 16000], ['http://vllm:8080/v1', 20000]]);
  });

  test('a reply cut off at max_tokens is rejected with ModelOutputTruncatedError', async () => {
    const f = makeFactories();
    const { verdictClient } = buildModelClients(readModelConfig({
      ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1', ORBITAL_MODEL_BYO_API_KEY: 'sk', ORBITAL_MODEL_BYO_MODEL: 'truncating',
    }), f.factories);
    const err = await verdictClient.chat({ messages: msg }).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(ModelOutputTruncatedError);
    expect(classifyFailure(err)).toBe('the model output was cut off at max_tokens');
  });

  test('openai is built without a baseUrl key at all', () => {
    const f = makeFactories();
    buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'openai', ORBITAL_MODEL_BYO_MODEL: 'gpt-x', ORBITAL_MODEL_BYO_API_KEY: 'sk' }), f.factories);
    expect(f.openai).toHaveBeenCalled();
    for (const [opts] of f.openai.mock.calls) expect('baseUrl' in opts).toBe(false);
  });

  test('local present: a down local endpoint fails closed and never reaches byo; fallback byo does reach it', async () => {
    const env = {
      ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1', ORBITAL_MODEL_BYO_API_KEY: 'sk',
      ORBITAL_MODEL_LOCAL_BASE_URL: 'http://vllm:8080/v1', ORBITAL_MODEL_LOCAL_MODEL: 'qwen',
    };
    const closed = makeFactories('http://vllm:8080/v1');
    const a = buildModelClients(readModelConfig(env), closed.factories);
    await expect(a.triageClient.chat({ messages: msg })).rejects.toThrow(LocalModelUnavailableError);
    expect(closed.calls.filter((c) => c.baseUrl === 'http://litellm:4000/v1')).toEqual([]);

    const open = makeFactories('http://vllm:8080/v1');
    const b = buildModelClients(readModelConfig({ ...env, ORBITAL_MODEL_FALLBACK: 'byo' }), open.factories);
    const res = await b.triageClient.chat({ messages: msg });
    expect(res.content).toEqual([{ type: 'text', text: 'from byo-verdict' }]);
  });

  test('fallback=byo without a local tier is reported as having no effect', () => {
    const f = makeFactories();
    const { notes } = buildModelClients(
      readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: 'sk', ORBITAL_MODEL_FALLBACK: 'byo' }), f.factories);
    expect(notes).toEqual([expect.stringContaining('fallback has no effect without models.local.baseUrl')]);
  });
});

describe('orchestrator barrel', () => {
  test('exports the model config/clients API', () => {
    expect(typeof orchestrator.buildModelClients).toBe('function');
    expect(typeof orchestrator.readModelConfig).toBe('function');
    expect(typeof orchestrator.startModelWireStub).toBe('function');
    // scripts/smoke-real-provider.mjs prints only this fixed-sentence classifier, never provider text
    expect(typeof orchestrator.classifyFailure).toBe('function');
  });
});

describe('buildAgentModelClients (ADR 0017)', () => {
  const env = { ORBITAL_MODEL_BYO_API_KEY: 'sk-test', ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1', ORBITAL_MODEL_BYO_MODEL: 'claude-sonnet-5-5' };
  const req: ChatRequest = { messages: [{ role: 'user', content: 'hi' }] } as ChatRequest;

  test('no overrides: every agent shares the global pair and only one pair is built', () => {
    const { factories, openai } = makeFactories();
    const out = buildAgentModelClients(readModelConfig(env), factories);
    for (const a of ['workloads', 'network', 'identity', 'posture'] as const) expect(out.agents[a]).toBe(out.global);
    expect(openai).toHaveBeenCalledTimes(2); // verdict + triage, as buildModelClients alone
  });

  test('an overridden agent calls its own model on the same endpoint with the same key and token floor', async () => {
    const { factories, calls, openai } = makeFactories();
    const out = buildAgentModelClients(readModelConfig({ ...env, ORBITAL_MODEL_AGENT_POSTURE_MODEL: 'claude-opus-5-5' }), factories);
    await out.agents.posture.verdictClient.chat(req);
    await out.agents.posture.triageClient.chat(req);
    await out.agents.network.verdictClient.chat(req);
    expect(calls.map((c) => c.model)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-5']);
    for (const c of calls) {
      expect(c.baseUrl).toBe('http://litellm:4000/v1');
      expect(c.req.maxTokens).toBeGreaterThanOrEqual(MIN_MAX_TOKENS);
    }
    for (const o of openai.mock.calls) expect(o[0].apiKey).toBe('sk-test');
    expect(out.agents.network).toBe(out.global);
  });

  test('with a local tier, an agent triage override stays on the local endpoint and still fails closed', async () => {
    const { factories, calls } = makeFactories('http://slm:8080/v1');
    const cfg = readModelConfig({ ...env, ORBITAL_MODEL_LOCAL_BASE_URL: 'http://slm:8080/v1', ORBITAL_MODEL_AGENT_NETWORK_TRIAGE_MODEL: 'qwen-large' });
    const out = buildAgentModelClients(cfg, factories);
    await expect(out.agents.network.triageClient.chat(req)).rejects.toBeInstanceOf(LocalModelUnavailableError);
    expect(calls.map((c) => [c.baseUrl, c.model])).toEqual([['http://slm:8080/v1', 'qwen-large']]);
  });

  test('a missing anthropic key leaves overridden agents unconfigured too (no network I/O)', async () => {
    const { factories, anthropic } = makeFactories();
    const cfg = readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_AGENT_POSTURE_MODEL: 'claude-opus-5-5' });
    const out = buildAgentModelClients(cfg, factories);
    await expect(out.agents.posture.verdictClient.chat(req)).rejects.toBeInstanceOf(ModelNotConfiguredError);
    expect(anthropic).not.toHaveBeenCalled();
  });
});

describe('buildAgentModelClients with named gateways (ADR 0017)', () => {
  const env = {
    ORBITAL_MODEL_BYO_API_KEY: 'sk-byo', ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1', ORBITAL_MODEL_BYO_MODEL: 'claude-sonnet-5-5',
    ORBITAL_MODEL_GATEWAYS: 'router,ant',
    ORBITAL_MODEL_GW_ROUTER_BASE_URL: 'https://router.example/v1', ORBITAL_MODEL_GW_ROUTER_API_KEY: 'sk-router',
    ORBITAL_MODEL_GW_ANT_PROVIDER: 'anthropic', ORBITAL_MODEL_GW_ANT_API_KEY: 'sk-ant',
  };
  const req: ChatRequest = { messages: [{ role: 'user', content: 'hi' }] } as ChatRequest;

  test('an agent on a gateway calls that endpoint with that key; other agents keep models.byo', async () => {
    const { factories, calls, openai } = makeFactories();
    const cfg = readModelConfig({ ...env, ORBITAL_MODEL_AGENT_NETWORK_GATEWAY: 'router', ORBITAL_MODEL_AGENT_NETWORK_MODEL: 'gpt-5' });
    const out = buildAgentModelClients(cfg, factories);
    await out.agents.network.verdictClient.chat(req);
    await out.agents.workloads.verdictClient.chat(req);
    expect(calls.map((c) => [c.baseUrl, c.model])).toEqual([['https://router.example/v1', 'gpt-5'], ['http://litellm:4000/v1', 'claude-sonnet-5-5']]);
    const keysByUrl = Object.fromEntries(openai.mock.calls.map(([o]) => [o.baseUrl, o.apiKey]));
    expect(keysByUrl).toEqual({ 'https://router.example/v1': 'sk-router', 'http://litellm:4000/v1': 'sk-byo' });
    for (const c of calls) expect(c.req.maxTokens).toBeGreaterThanOrEqual(MIN_MAX_TOKENS);
    expect(out.notes).toContain('models.gateways.ant is defined but no agent uses it (set models.agents.<agent>.gateway)');
  });

  test('an anthropic gateway uses the native client with only its own key and never a credentials path', async () => {
    const { factories, anthropic } = makeFactories();
    const out = buildAgentModelClients(readModelConfig({ ...env, ORBITAL_MODEL_AGENT_POSTURE_GATEWAY: 'ant' }), factories);
    await out.agents.posture.verdictClient.chat(req);
    expect(anthropic.mock.calls.map(([o]) => [o.apiKey, o.model, o.credentialsPath, o.baseUrl])).toEqual([
      ['sk-ant', 'claude-sonnet-5-5', undefined, undefined],
      ['sk-ant', 'claude-haiku-5-5', undefined, undefined],
    ]);
  });

  test('a keyless anthropic gateway fails closed without I/O for its agents only', async () => {
    const { factories, anthropic } = makeFactories();
    const out = buildAgentModelClients(readModelConfig({ ...env, ORBITAL_MODEL_GW_ANT_API_KEY: '', ORBITAL_MODEL_AGENT_POSTURE_GATEWAY: 'ant' }), factories);
    await expect(out.agents.posture.verdictClient.chat(req)).rejects.toBeInstanceOf(ModelNotConfiguredError);
    await expect(out.agents.posture.triageClient.chat(req)).rejects.toBeInstanceOf(ModelNotConfiguredError);
    expect(anthropic).not.toHaveBeenCalled();
    await expect(out.agents.network.verdictClient.chat(req)).resolves.toBeDefined();
  });

  test('with a local tier, a gateway agent still triages locally and fails closed when it is down', async () => {
    const { factories, calls } = makeFactories('http://slm:8080/v1');
    const cfg = readModelConfig({ ...env, ORBITAL_MODEL_LOCAL_BASE_URL: 'http://slm:8080/v1',
      ORBITAL_MODEL_AGENT_NETWORK_GATEWAY: 'router', ORBITAL_MODEL_AGENT_NETWORK_MODEL: 'gpt-5' });
    const out = buildAgentModelClients(cfg, factories);
    await expect(out.agents.network.triageClient.chat(req)).rejects.toBeInstanceOf(LocalModelUnavailableError);
    expect(calls.every((c) => c.baseUrl === 'http://slm:8080/v1')).toBe(true);
  });
});
