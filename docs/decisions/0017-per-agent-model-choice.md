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
- **Cost.** BudgetGate already takes the model of the run's verdict client, so the per-run cap is
  priced per agent. `models.byo.pricing` still prices only the global model.

No new dependency.

## Consequences

- An unknown model name is priced at agent-llm's fallback rate; per-model pricing overrides are a
  follow-up.
- Different endpoints or keys per agent are not possible yet.

## Alternatives rejected

- **Named gateways in the same change** (`models.gateways.<name>` with their own provider, URL,
  Secret and NetworkPolicy, chosen per agent). This is the planned next step, but it multiplies the
  Secret and egress render logic and its review surface. With LiteLLM, model names alone cover the
  main need.
- **A per-agent `models.byo` copy.** Duplicates keys and egress for every agent and makes the
  default case harder to read.
- **Per-investigation-kind models.** Finer than operators asked for; can be layered later on the
  same resolver.
