/** Pure env -> model configuration for the orchestrator (no I/O, no client construction).
 *
 *  Env contract (rendered by charts/orbital/templates/deployment.yaml):
 *  ORBITAL_MODEL_BYO_{PROVIDER,MODEL,TRIAGE_MODEL,BASE_URL,API_KEY,PRICE_IN,PRICE_OUT},
 *  ORBITAL_MODEL_LOCAL_{BASE_URL,MODEL,API_KEY}, ORBITAL_MODEL_FALLBACK,
 *  ORBITAL_MODEL_AGENT_<WORKLOADS|NETWORK|IDENTITY|POSTURE>_{MODEL,TRIAGE_MODEL} (per-agent overrides, ADR 0017).
 *  Empty strings mean "unset": the chart always renders some of these variables, possibly empty.
 *  The API key is never echoed by anything exported here (see describeModelConfig). */

export const BYO_PROVIDERS = ['anthropic', 'openai', 'openai-compatible'] as const;
export type ByoProvider = (typeof BYO_PROVIDERS)[number];

/** The agents (orbits) whose models can be chosen one by one (ADR 0017). */
export const MODEL_AGENTS = ['workloads', 'network', 'identity', 'posture'] as const;
export type ModelAgent = (typeof MODEL_AGENTS)[number];

/** A per-agent override. An unset field falls back to the global field of the same name. */
export interface AgentModelOverride {
  /** Verdict model on the BYO endpoint. */
  model?: string;
  /** Triage model: the local endpoint's model when a local tier exists, otherwise the BYO triage model. */
  triageModel?: string;
}

export class ModelConfigError extends Error {
  override name = 'ModelConfigError';
}

export interface ModelConfig {
  byo: {
    provider: ByoProvider;
    model: string;
    triageModel: string;
    baseUrl?: string;
    apiKey: string;
    keyState: 'set' | 'missing' | 'placeholder';
    pricing?: { inputUsdPerMtok: number; outputUsdPerMtok: number };
  };
  local?: { baseUrl: string; model: string; apiKey: string };
  fallback: 'byo' | 'fail';
  triageTier: 'local' | 'byo';
  /** Only agents with at least one override are present. */
  agents: Partial<Record<ModelAgent, AgentModelOverride>>;
}

const ANTHROPIC_DEFAULT_MODEL = 'claude-sonnet-5-5';
const ANTHROPIC_DEFAULT_TRIAGE_MODEL = 'claude-haiku-5-5';
const COMPATIBLE_DEFAULT_MODEL = 'byo-verdict';
const LOCAL_DEFAULT_MODEL = 'local-triage';
const PLACEHOLDER_KEY = 'stub';

type Env = Record<string, string | undefined>;

function read(env: Env, name: string): string {
  return (env[name] ?? '').trim();
}

function readPrice(env: Env, name: string): number | undefined {
  const raw = read(env, name);
  if (raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new ModelConfigError(`${name} must be a non-negative number (got "${raw}")`);
  return n;
}

export function readModelConfig(env: Env): ModelConfig {
  const providerRaw = read(env, 'ORBITAL_MODEL_BYO_PROVIDER') || 'openai-compatible';
  if (!(BYO_PROVIDERS as readonly string[]).includes(providerRaw)) {
    throw new ModelConfigError(`models.byo.provider must be one of ${BYO_PROVIDERS.join(', ')} (got "${providerRaw}")`);
  }
  const provider = providerRaw as ByoProvider;

  const byoBaseUrl = read(env, 'ORBITAL_MODEL_BYO_BASE_URL');
  if (provider === 'openai-compatible' && !byoBaseUrl) {
    throw new ModelConfigError('models.byo.baseUrl is required for provider openai-compatible');
  }

  const explicitModel = read(env, 'ORBITAL_MODEL_BYO_MODEL');
  let model: string;
  if (explicitModel) model = explicitModel;
  else if (provider === 'anthropic') model = ANTHROPIC_DEFAULT_MODEL;
  else if (provider === 'openai-compatible') model = COMPATIBLE_DEFAULT_MODEL;
  else throw new ModelConfigError('models.byo.model is required for provider openai');

  const explicitTriage = read(env, 'ORBITAL_MODEL_BYO_TRIAGE_MODEL');
  const triageModel = explicitTriage || (provider === 'anthropic' ? ANTHROPIC_DEFAULT_TRIAGE_MODEL : model);

  const apiKey = read(env, 'ORBITAL_MODEL_BYO_API_KEY');
  const keyState: ModelConfig['byo']['keyState'] =
    apiKey === '' ? 'missing' : apiKey === PLACEHOLDER_KEY ? 'placeholder' : 'set';

  const fallbackRaw = read(env, 'ORBITAL_MODEL_FALLBACK') || 'fail';
  if (fallbackRaw !== 'byo' && fallbackRaw !== 'fail') {
    throw new ModelConfigError(`models.byo.fallback must be one of byo, fail (got "${fallbackRaw}")`);
  }

  const priceIn = readPrice(env, 'ORBITAL_MODEL_BYO_PRICE_IN');
  const priceOut = readPrice(env, 'ORBITAL_MODEL_BYO_PRICE_OUT');
  if ((priceIn === undefined) !== (priceOut === undefined)) {
    throw new ModelConfigError('models.byo.pricing needs both inputUsdPerMtok and outputUsdPerMtok');
  }

  const localBaseUrl = read(env, 'ORBITAL_MODEL_LOCAL_BASE_URL');
  const local = localBaseUrl
    ? {
        baseUrl: localBaseUrl,
        model: read(env, 'ORBITAL_MODEL_LOCAL_MODEL') || LOCAL_DEFAULT_MODEL,
        apiKey: read(env, 'ORBITAL_MODEL_LOCAL_API_KEY'),
      }
    : undefined;

  const agents: ModelConfig['agents'] = {};
  for (const agent of MODEL_AGENTS) {
    const prefix = `ORBITAL_MODEL_AGENT_${agent.toUpperCase()}_`;
    const agentModel = read(env, `${prefix}MODEL`);
    const agentTriage = read(env, `${prefix}TRIAGE_MODEL`);
    if (!agentModel && !agentTriage) continue;
    agents[agent] = { ...(agentModel ? { model: agentModel } : {}), ...(agentTriage ? { triageModel: agentTriage } : {}) };
  }

  return {
    agents,
    byo: {
      provider, model, triageModel, apiKey, keyState,
      ...(byoBaseUrl ? { baseUrl: byoBaseUrl } : {}),
      ...(priceIn !== undefined && priceOut !== undefined
        ? { pricing: { inputUsdPerMtok: priceIn, outputUsdPerMtok: priceOut } }
        : {}),
    },
    local,
    fallback: fallbackRaw,
    triageTier: local ? 'local' : 'byo',
  };
}

function hostOf(baseUrl: string | undefined): string {
  if (!baseUrl) return 'default';
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'invalid-url';
  }
}

/** The effective configuration of one agent: the global config with that agent's overrides applied.
 *  An agent with no override gets `cfg` back unchanged (same object). The triage override lands on
 *  the tier triage actually runs on: the local endpoint's model with a local tier, the BYO triage
 *  model without one. The local tier's emergency fallback uses the agent's verdict model. */
export function resolveAgentModelConfig(cfg: ModelConfig, agent: ModelAgent): ModelConfig {
  const o = cfg.agents[agent];
  if (!o) return cfg;
  return {
    ...cfg,
    byo: {
      ...cfg.byo,
      model: o.model ?? cfg.byo.model,
      triageModel: !cfg.local && o.triageModel ? o.triageModel : cfg.byo.triageModel,
    },
    local: cfg.local && o.triageModel ? { ...cfg.local, model: o.triageModel } : cfg.local,
  };
}

/** One log line per agent that overrides a model; empty when none does. Never includes a key. */
export function describeAgentModels(cfg: ModelConfig): string[] {
  return MODEL_AGENTS.filter((a) => cfg.agents[a]).map((agent) => {
    const r = resolveAgentModelConfig(cfg, agent);
    const triage = r.local ? `local/${r.local.model}` : `${r.byo.provider}/${r.byo.triageModel}`;
    return `models[${agent}]: verdict=${r.byo.provider}/${r.byo.model}; triage=${triage}`;
  });
}

/** One log line naming what is configured. Never includes the key, only its state. */
export function describeModelConfig(cfg: ModelConfig): string {
  const { byo, local } = cfg;
  const triage = local
    ? `local/${local.model} endpoint=${hostOf(local.baseUrl)}`
    : `${byo.provider}/${byo.triageModel} (no local model: cluster data is sent to the BYO provider)`;
  return (
    `models: verdict=${byo.provider}/${byo.model} endpoint=${hostOf(byo.baseUrl)} key=${byo.keyState}; ` +
    `triage=${triage}; fallback=${cfg.fallback}`
  );
}
