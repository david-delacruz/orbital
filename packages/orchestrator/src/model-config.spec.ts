import { describe, test, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readModelConfig, describeModelConfig, describeAgentModels, resolveAgentModelConfig, ModelConfigError } from './model-config.js';

const base = { ORBITAL_MODEL_BYO_API_KEY: 'sk-test' };

describe('readModelConfig', () => {
  test('defaults to openai-compatible and requires a byo base URL (back-compat)', () => {
    expect(() => readModelConfig({ ...base })).toThrow(ModelConfigError);
    expect(() => readModelConfig({ ...base })).toThrow(/models\.byo\.baseUrl/);
    const cfg = readModelConfig({ ...base, ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1' });
    expect(cfg.byo).toMatchObject({ provider: 'openai-compatible', model: 'byo-verdict', triageModel: 'byo-verdict', baseUrl: 'http://litellm:4000/v1' });
  });
  test('anthropic defaults: sonnet 5.5 verdict, haiku 5.5 triage, no base URL needed', () => {
    const cfg = readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'anthropic' });
    expect(cfg.byo).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5', triageModel: 'claude-haiku-5-5', keyState: 'set' });
    expect(cfg.local).toBeUndefined();
    expect(cfg.triageTier).toBe('byo');
  });
  test('empty-string model env is treated as unset (chart always renders the var)', () => {
    const cfg = readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_MODEL: '', ORBITAL_MODEL_BYO_TRIAGE_MODEL: '' });
    expect(cfg.byo.model).toBe('claude-sonnet-5-5');
  });
  test('explicit models win', () => {
    const cfg = readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_MODEL: 'claude-opus-5-5', ORBITAL_MODEL_BYO_TRIAGE_MODEL: 'claude-sonnet-5-5' });
    expect(cfg.byo).toMatchObject({ model: 'claude-opus-5-5', triageModel: 'claude-sonnet-5-5' });
  });
  test('openai requires an explicit model', () => {
    expect(() => readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'openai' })).toThrow(/models\.byo\.model is required/);
  });
  test('rejects an unknown provider with the allowed list', () => {
    expect(() => readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'Anthropic' })).toThrow(/anthropic, openai, openai-compatible/);
  });
  test.each([['', 'missing'], ['   ', 'missing'], ['stub', 'placeholder'], ['sk-x\n', 'set']])('key %j -> keyState %s (trimmed)', (key, state) => {
    const cfg = readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: key });
    expect(cfg.byo.keyState).toBe(state);
    if (state === 'set') expect(cfg.byo.apiKey).toBe('sk-x');
  });
  test('local tier present only when its base URL is set; triage then runs locally', () => {
    const cfg = readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_LOCAL_BASE_URL: 'http://vllm:8080/v1', ORBITAL_MODEL_LOCAL_MODEL: 'qwen' });
    expect(cfg.local).toMatchObject({ baseUrl: 'http://vllm:8080/v1', model: 'qwen' });
    expect(cfg.triageTier).toBe('local');
  });
  test('fallback defaults to fail and rejects other values', () => {
    expect(readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'anthropic' }).fallback).toBe('fail');
    expect(() => readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_FALLBACK: 'yes' })).toThrow(/byo, fail/);
  });
  test('reads optional pricing override as numbers', () => {
    const cfg = readModelConfig({ ...base, ORBITAL_MODEL_BYO_PROVIDER: 'openai', ORBITAL_MODEL_BYO_MODEL: 'gpt-x', ORBITAL_MODEL_BYO_PRICE_IN: '1.5', ORBITAL_MODEL_BYO_PRICE_OUT: '6' });
    expect(cfg.byo.pricing).toEqual({ inputUsdPerMtok: 1.5, outputUsdPerMtok: 6 });
  });
});

describe('describeModelConfig', () => {
  test('names provider, models, endpoint host and triage tier; never contains the key (200 random keys)', () => {
    for (let i = 0; i < 200; i++) {
      const key = `sk-ant-${randomBytes(16).toString('hex')}`;
      const line = describeModelConfig(readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: key }));
      expect(line).not.toContain(key);
      expect(line).not.toContain(key.slice(7, 23));
    }
    const line = describeModelConfig(readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: 'k' }));
    expect(line).toContain('verdict=anthropic/claude-sonnet-5-5');
    expect(line).toContain('triage=anthropic/claude-haiku-5-5 (no local model: cluster data is sent to the BYO provider)');
    expect(line).toContain('key=set');
  });
  test('reports a missing key without failing', () => {
    expect(describeModelConfig(readModelConfig({ ORBITAL_MODEL_BYO_PROVIDER: 'anthropic', ORBITAL_MODEL_BYO_API_KEY: 'stub' }))).toContain('key=placeholder');
  });
});

describe('per-agent model overrides (ADR 0017)', () => {
  const litellm = { ...base, ORBITAL_MODEL_BYO_BASE_URL: 'http://litellm:4000/v1', ORBITAL_MODEL_BYO_MODEL: 'claude-sonnet-5-5' };

  test('no override env: agents is empty and every agent resolves to the same config object', () => {
    const cfg = readModelConfig({ ...litellm, ORBITAL_MODEL_AGENT_NETWORK_MODEL: '', ORBITAL_MODEL_AGENT_NETWORK_TRIAGE_MODEL: '  ' });
    expect(cfg.agents).toEqual({});
    for (const a of ['workloads', 'network', 'identity', 'posture'] as const) expect(resolveAgentModelConfig(cfg, a)).toBe(cfg);
    expect(describeAgentModels(cfg)).toEqual([]);
  });

  test('reads overrides per agent, each field independently', () => {
    const cfg = readModelConfig({
      ...litellm,
      ORBITAL_MODEL_AGENT_POSTURE_MODEL: 'claude-opus-5-5',
      ORBITAL_MODEL_AGENT_NETWORK_TRIAGE_MODEL: 'gpt-mini',
    });
    expect(cfg.agents).toEqual({ posture: { model: 'claude-opus-5-5' }, network: { triageModel: 'gpt-mini' } });
  });

  test('without a local tier: model overrides the verdict model, triageModel the byo triage model, unset fields fall back', () => {
    const cfg = readModelConfig({ ...litellm, ORBITAL_MODEL_BYO_TRIAGE_MODEL: 'claude-haiku-5-5', ORBITAL_MODEL_AGENT_POSTURE_MODEL: 'claude-opus-5-5' });
    const posture = resolveAgentModelConfig(cfg, 'posture');
    expect(posture.byo).toMatchObject({ model: 'claude-opus-5-5', triageModel: 'claude-haiku-5-5', baseUrl: 'http://litellm:4000/v1', apiKey: 'sk-test' });
    expect(cfg.byo.model).toBe('claude-sonnet-5-5'); // global untouched
    const network = resolveAgentModelConfig(readModelConfig({ ...litellm, ORBITAL_MODEL_AGENT_NETWORK_TRIAGE_MODEL: 'gpt-mini' }), 'network');
    expect(network.byo).toMatchObject({ model: 'claude-sonnet-5-5', triageModel: 'gpt-mini' });
  });

  test('with a local tier: triageModel picks the local endpoint model, never moves triage off the local endpoint', () => {
    const cfg = readModelConfig({
      ...litellm,
      ORBITAL_MODEL_LOCAL_BASE_URL: 'http://slm:8080/v1', ORBITAL_MODEL_LOCAL_MODEL: 'qwen-small',
      ORBITAL_MODEL_AGENT_IDENTITY_TRIAGE_MODEL: 'qwen-large',
    });
    const identity = resolveAgentModelConfig(cfg, 'identity');
    expect(identity.local).toEqual({ baseUrl: 'http://slm:8080/v1', model: 'qwen-large', apiKey: '' });
    expect(identity.triageTier).toBe('local');
    expect(identity.byo.triageModel).toBe(cfg.byo.triageModel);
    expect(cfg.local!.model).toBe('qwen-small');
    expect(describeAgentModels(cfg)).toEqual(['models[identity]: verdict=openai-compatible/claude-sonnet-5-5; triage=local/qwen-large']);
  });

  test('describeAgentModels never prints the key', () => {
    const key = `sk-${randomBytes(8).toString('hex')}`;
    const cfg = readModelConfig({ ...litellm, ORBITAL_MODEL_BYO_API_KEY: key, ORBITAL_MODEL_AGENT_WORKLOADS_MODEL: 'm' });
    expect(describeAgentModels(cfg).join('\n')).not.toContain(key);
    expect(describeAgentModels(cfg)).toEqual(['models[workloads]: verdict=openai-compatible/m; triage=openai-compatible/claude-sonnet-5-5']);
  });
});
