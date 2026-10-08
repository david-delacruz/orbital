# 0008 — SaaS model provider and external egress

Status: accepted, 2026-10-07.

## Context

Orbital needed an in-cluster model for both tiers: a local SLM for triage and an OpenAI-compatible
endpoint for the verdict. A stranger with only a SaaS API key could not install it. The goal is
one `helm install` line with a provider flag and a key
(`--set models.byo.provider=anthropic --set models.byo.existingSecret=my-key`), without changing
the in-cluster OpenAI-compatible path that production (OVH, LiteLLM) already runs.

Three decisions follow from that and are durable: the transport used for Anthropic, how pods are
allowed to reach a public API, and what data now leaves the cluster.

## Decision

**Transport (D1).** `models.byo.provider` is `anthropic | openai | openai-compatible`, default
`openai-compatible` (so values files with no `provider` key, such as OVH, behave as before).
Anthropic uses `createAnthropic` from `@ai-craft/agent-llm`, the native Messages API. There is no
new runtime dependency: `@anthropic-ai/sdk@0.92.0` is already a dependency of
`@ai-craft/agent-llm@0.1.1`, which is already one of the two registry dependencies this project
allows. `openai` uses the same `createOpenAI` client against the public API. A gateway in front of
Anthropic is supported through the SDK's `ANTHROPIC_BASE_URL` env var, set by the chart from
`models.byo.baseUrl` (a value ending in `/v1` is rejected at render time).

**Missing key never crashes and never calls out (D5).** For `anthropic`/`openai`, an empty key or
the chart placeholder `stub` produces a client whose `chat()` rejects `ModelNotConfiguredError`
with no network I/O. `createAnthropic` is only ever called with a non-empty key and no
credentials path, so it cannot read a credentials file or the host's `ANTHROPIC_API_KEY`. The
failure is recorded as an Inconclusive verdict with the fixed cause `no model API key is
configured (set models.byo.existingSecret or models.byo.apiKey)`.

**Optional local tier (D4).** An empty `models.local.baseUrl` means no local tier: triage runs on
the BYO client with a cheaper triage model (Haiku 5.5 for Anthropic). When a local endpoint is
configured, behaviour is unchanged (fail-closed `fallback: fail` by default).

**Revision of `plan_v1.md:17` (D11).** That plan says "Cluster data never leaves the local model
without an explicit operator opt-in". Choosing a SaaS provider with no local endpoint is now that
opt-in. With a SaaS provider, triage input (pod specs including annotations, events, deployments,
RBAC objects, redacted pod logs) and verdict input leave the cluster. `redactSecrets()` covers pod
logs only and is best-effort. The data boundary is stated in the chart NOTES, the startup
`models:` log line and `docs/model-providers.md`.

**External egress (D8/D9).** `models.byo.networkPolicy.external` adds an egress rule for TCP 443 to
`0.0.0.0/0` minus RFC1918, CGNAT (`100.64.0.0/10`), link-local/cloud metadata (`169.254.0.0/16`),
loopback and the API-server CIDR (when IPv4). It is on automatically for provider `anthropic` or
`openai` with no `baseUrl` (`external.mode: auto|on|off`, default `auto`). `mode` is a string enum because a null tri-state
cannot be reverted under Helm 3.16 `--reuse-values` (nulls are dropped before the merge); the old
boolean `enabled` was removed and setting it fails the render with a pointer to `mode`.
`additionalCIDRs` adds ipBlocks without `except` (for a private egress proxy). The byo tier must
have a path: a `podSelector` or external egress, otherwise render fails naming both options. An
enabled rule with empty `cidrs` and empty `additionalCIDRs` also fails the render (an ipBlock-less
`to` would allow all destinations, including RFC1918 and cloud metadata).

**Max tokens floor (D7).** The Anthropic client is wrapped so every request sends
`maxTokens >= 16000`. agent-llm defaults to 1024 and Sonnet 5.5 / Opus 5.5 think adaptively, which
consumes `max_tokens` and truncates the JSON answer. 16000 stays under the SDK's non-streaming
guard. Spend stays bounded by `maxUsdPerRun` and `maxUsdPerDay`, with overshoot margins:
`maxUsdPerRun` is checked once per investigation (BudgetGate), so a single investigation can
exceed it by up to N model calls (each now up to 16000 output tokens), and the daily cap can be
overshot by at most one investigation.

**Pricing (D10).** Orbital registers model prices at startup (`packages/orchestrator/src/
model-pricing.ts`) from Anthropic's published first-party rates, plus an optional
`models.byo.pricing` override, because agent-llm prices unknown IDs at Sonnet 4.6 rates and
underprices Haiku 5.5 and 4.5. This is removed once `../ai-craft` carries the 5.x profiles (todo.md F1/F5).

## Consequences

- One install line works with only a provider and a key. The in-cluster OpenAI-compatible path
  (OVH shape, `apiKey: ""` on both tiers as in the real `values-ovh.yaml`) gains exactly two env
  lines in the pod spec (`ORBITAL_MODEL_BYO_PROVIDER`, `ORBITAL_MODEL_BYO_TRIAGE_MODEL`).
  `helm upgrade` preserves an empty key by looking up the live Secret, while offline
  `helm template` and GitOps renders show the `stub` placeholder in the Secret for an empty key
  (documented in `values.yaml`), and `secretKeyRef` key names are now quoted (same value).
  `scripts/check-chart-render.sh` checks this against a fixture whose baseline was rendered from
  the pre-change chart, and renders the real `values-ovh.yaml` read-only.
- With a SaaS provider and no local model, every scan's raw triage input goes to a third party.
  Operators who cannot accept that keep a local tier.
- The NetworkPolicy selects the whole pod, so the `server` container shares the 443 egress (no SSRF
  primitive in `server` today; follow-up in todo.md: move it into its own Deployment).
  Core NetworkPolicy cannot match hostnames; Cilium `toFQDNs` or Calico domain policy is the tighter
  option and is documented, not rendered. Some CNIs do not enforce NetworkPolicy at all.
- Known gaps: agent-llm maps `stop_reason: "refusal"` to `end_turn`, so a refusal surfaces as an
  unclassified parse error (todo.md F3). IPv6 is not in the default external rule (use
  `additionalCIDRs`). The 16000 floor raises the worst-case cost of one call (capped by the
  budgets). Price data lives in two places until the `../ai-craft` follow-up lands.

## Alternatives rejected

- **Anthropic's OpenAI-compatible endpoint through `createOpenAI`.** Works with zero new code
  paths, but Anthropic positions it for evaluation, it drops Anthropic-specific fields, and cost
  keys would read `openai/claude-*`. The native client gives correct usage/caching fields and
  native error types that `classifyFailure` already matches.
- **A direct `@anthropic-ai/sdk` dependency with our own client.** Needs a dependency decision and
  duplicates agent-llm's mapping for no benefit.
- **Pinning provider IP ranges by default.** Provider ranges change; a stale list silently breaks
  installs. Operators can opt in through `cidrs`.
- **Rendering Cilium/Calico FQDN policy.** Tightest option but CNI-specific. Documented in
  `docs/model-providers.md` as an operator choice.
