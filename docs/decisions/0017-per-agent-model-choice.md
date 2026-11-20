# 0017 — Per-agent model choice

Status: accepted, 2026-11-20.

## Context

All four agents (workloads, network, identity, posture) shared one triage client and one verdict
client built from `models.local` / `models.byo` (ADR 0008). Operators want to choose the model per
agent, for example Opus for posture verdicts and a cheap model for network triage, usually behind
an OpenAI-compatible gateway such as LiteLLM that already fronts several providers.

## Decision

- **Model names only, on the existing endpoints.** `models.agents.<agent>.{model,triageModel}`
  overrides the model name for one agent; an empty field falls back to the global field. The
  endpoint, key, provider and NetworkPolicy are unchanged, so no new Secret or egress path exists.
  Behind LiteLLM this already allows a different provider per agent, because it routes by model name.
- **Triage stays on its tier.** `triageModel` sets `models.local.model` when a local tier is
  configured and `models.byo.triageModel` otherwise. An override can never move triage from the
  local endpoint to the BYO endpoint, so the fail-closed data boundary of ADR 0008 (D4, D11) holds
  per agent. The local tier's emergency fallback (`fallback: byo`) uses the agent's verdict model.
- **One builder.** Each overridden agent's clients are built by the same `buildModelClients`, so
  the key (D5) and max-tokens (D7) invariants apply to every agent. Agents without an override
  share the global pair: an install that sets nothing builds exactly the clients it built before.
- **Transport.** The chart renders `ORBITAL_MODEL_AGENT_<AGENT>_{MODEL,TRIAGE_MODEL}` only for
  non-empty values, so default renders are byte-identical. The schema rejects unknown agent keys.
- **Named gateways (amendment, 2026-11-20).** `models.gateways.<name>` defines another endpoint
  (provider, baseUrl, key, NetworkPolicy) with the same fields and render guards as `models.byo`;
  `models.agents.<agent>.gateway` picks one. The agent's BYO tier (verdict, and triage without a
  local tier) then uses that endpoint and key, and nothing else of `models.byo`; `model` is required
  unless the gateway is `anthropic`. Env: `ORBITAL_MODEL_GATEWAYS` lists the names,
  `ORBITAL_MODEL_GW_<NAME>_{PROVIDER,BASE_URL,API_KEY}` carries each (names are
  `[a-z][a-z0-9-]*`, so the upper-cased env form cannot collide). Chart-managed keys are
  `gw-<name>-api-key` in the existing model-keys Secret. An `anthropic` gateway takes no
  `baseUrl` and cannot coexist with an anthropic `models.byo` behind a `baseUrl`, because the
  Anthropic client only reads the process-wide `ANTHROPIC_BASE_URL`; the render and the config
  reader both refuse it.
- **Cost.** BudgetGate already takes the model of the run's verdict client, so the per-run cap is
  priced per agent. `models.byo.pricing` still prices only the global model.

No new dependency.

## Consequences

- An unknown model name is priced at agent-llm's fallback rate; per-model pricing overrides are a
  follow-up.
- Every gateway's egress rule applies to the whole orchestrator pod, so at the network level each
  agent can reach every configured gateway; which agent uses which is enforced in process only.
- A gateway's external rule reuses the `models.byo` except list; a per-gateway list is a follow-up.

## Alternatives rejected

- **Passing a base URL to the Anthropic client per gateway.** agent-llm's `createAnthropic` has no
  base URL option; adding one is a change in `../ai-craft`, not here. Until then, gateways in front of
  Anthropic use `openai-compatible`.
- **A per-agent `models.byo` copy.** Duplicates keys and egress for every agent and makes the
  default case harder to read.
- **Per-investigation-kind models.** Finer than operators asked for; can be layered later on the
  same resolver.
