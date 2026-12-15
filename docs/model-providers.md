# Model providers

Orbital sends cluster data to a model for triage and writes verdicts with a model. You choose
where those models run. Decision record: `docs/decisions/0008-saas-model-provider-and-external-egress.md`.

## Quick start (Anthropic)

```bash
kubectl -n orbital create secret generic my-key --from-literal=api-key="$ANTHROPIC_API_KEY"
helm install orbital charts/orbital -n orbital --create-namespace \
  --set models.byo.provider=anthropic \
  --set models.byo.existingSecret=my-key
```

Create the Secret first. `--set models.byo.apiKey=...` also works but stores the key in the Helm
release record, so prefer `existingSecret`. The chart opens the egress rule for the provider by
default; no NetworkPolicy values are needed. The install prints the effective model, data
boundary, egress and daily cap in its NOTES.

## Providers and models

| `models.byo.provider` | Verdict `model` default | `triageModel` default (used only without a local tier) |
|---|---|---|
| `anthropic` | `claude-sonnet-5-5` | `claude-haiku-5-5` |
| `openai` | none, `models.byo.model` is required | same as `model` |
| `openai-compatible` | `byo-verdict` | same as `model` |

Documented Anthropic IDs and list prices (USD per million input/output tokens): `claude-sonnet-5-5`
$2/$10, `claude-opus-5-5` $4/$20, `claude-haiku-5-5` $0.10/$0.50 (up to 100K-token prompts), `claude-fable-5-1` $10/$50.
Any other model string is passed through unchanged. Opus 5.5 and Fable 5.1 are opt-in through
`models.byo.model`.

`models.byo.baseUrl` with `provider=anthropic` points at a gateway root WITHOUT `/v1` (the client
appends `/v1/messages`); the chart passes it as `ANTHROPIC_BASE_URL`. For an in-cluster gateway set
`models.byo.networkPolicy.podSelector` and `namespaceSelector`; external egress then stays off.

## Keeping an in-cluster model (LiteLLM, vLLM, Ollama)

Nothing changes for OpenAI-compatible endpoints. No `provider` key (or an empty one) with a `baseUrl` set means
`openai-compatible`, which needs a pod/namespace selector for the NetworkPolicy. With neither a `provider` nor a
`baseUrl`, the provider is `anthropic`, and the install stops with a message naming the missing key until
`models.byo.existingSecret` (or `apiKey`) is set:

```yaml
models:
  local:
    baseUrl: http://litellm.orbital.svc.cluster.local:4000/v1
    model: claude-haiku-4-5
    networkPolicy:
      podSelector: { app: litellm }
      namespaceSelector: { kubernetes.io/metadata.name: orbital }
      port: 4000
  byo:
    baseUrl: http://litellm.orbital.svc.cluster.local:4000/v1
    model: claude-sonnet-5
    fallback: fail
    networkPolicy:
      podSelector: { app: litellm }
      namespaceSelector: { kubernetes.io/metadata.name: orbital }
      port: 4000
```

## Per-agent models

Each agent (orbit) can run on its own model. Leave a field empty to use the global setting.

```yaml
models:
  byo:
    baseUrl: http://litellm.orbital.svc.cluster.local:4000/v1
    model: claude-sonnet-5-5          # default verdict model for every agent
    triageModel: claude-haiku-5-5     # default triage model (no local tier)
  agents:
    posture:
      model: claude-opus-5-5          # posture verdicts on Opus
    network:
      triageModel: gpt-5-mini         # any model name your LiteLLM config routes
```

Rules (ADR 0017):

- Without a `gateway`, only the model name changes: the agent uses the same `models.byo` endpoint,
  key and egress rule (see [Named gateways](#named-gateways) for another endpoint). Behind LiteLLM this is enough to mix
  providers per agent: LiteLLM routes by model name.
- `model` replaces the verdict model for that agent. `triageModel` replaces the model on the tier
  triage actually runs on: `models.local.model` when `models.local.baseUrl` is set (triage never
  moves off the local endpoint, and still fails closed), otherwise `models.byo.triageModel`.
- The per-run cost cap is checked against the agent's own verdict model. Models Orbital has no
  price for are estimated at agent-llm's fallback rate; `models.byo.pricing` prices only the
  global `models.byo.model`.
- The startup log prints one `models[<agent>]` line per agent that has an override, and the install
  NOTES list them.
- Valid agents are `workloads`, `network`, `identity` and `posture`; any other key fails the render.

## Named gateways

To give an agent its own endpoint and key, define a gateway and point the agent at it:

```yaml
models:
  gateways:
    openrouter:                         # lower-case [a-z][a-z0-9-]*; "byo" and "local" are reserved
      provider: openai-compatible       # | anthropic | openai
      baseUrl: https://openrouter.ai/api/v1
      existingSecret: openrouter-key    # key "api-key" (existingSecretKey)
      networkPolicy:
        external: { mode: on }          # SaaS URL behind an openai-compatible provider: say so
    anthropic-direct:
      provider: anthropic               # public API, external egress on automatically
      existingSecret: anthropic-key
    team-litellm:
      baseUrl: http://litellm.ai.svc.cluster.local:4000/v1
      existingSecret: team-litellm-key
      networkPolicy:
        podSelector: { app: litellm }
        namespaceSelector: { kubernetes.io/metadata.name: ai }
        port: 4000
  agents:
    network:  { gateway: openrouter, model: openai/gpt-5 }
    posture:  { gateway: anthropic-direct, model: claude-opus-5-5 }
    identity: { gateway: team-litellm, model: claude-sonnet-5-5, triageModel: claude-haiku-5-5 }
```

Rules:

- A gateway has the same fields as `models.byo` (`provider`, `baseUrl`, `apiKey`/`existingSecret`,
  `networkPolicy`) and the same guards: `openai-compatible` needs a `baseUrl`, every gateway needs an
  egress path (`podSelector` + `namespaceSelector`, or `external`), and `apiKey` with
  `existingSecret` fails. `external.mode: auto` is on for `anthropic`/`openai` without a `baseUrl`.
  The external rule reuses the `models.byo.networkPolicy.external.except` list.
- An agent on a gateway runs its verdict there, and its triage too when there is no local tier.
  With a local tier, triage stays on `models.local` and fails closed as before.
- `model` is required for an agent on an `openai-compatible` or `openai` gateway. An `anthropic`
  gateway defaults to `claude-sonnet-5-5` / `claude-haiku-5-5`. Nothing else of `models.byo`
  carries over to an agent on a gateway.
- Keys: prefer `existingSecret`. A chart-managed key is stored as `gw-<name>-api-key` in the
  `<release>-model-keys` Secret, with the same upgrade behaviour as the other keys (`stub` until set).
- `provider: anthropic` gateways take no `baseUrl`, and cannot be combined with
  `models.byo.provider=anthropic` plus `models.byo.baseUrl`: the Anthropic client reads one
  process-wide base URL. For a gateway in front of Anthropic use `openai-compatible`.
- The startup log prints the gateway, host and key state per agent, and warns about gateways no
  agent uses and SaaS gateways without a key. The install NOTES list the gateways.
- Every gateway's egress is opened on the orchestrator pod, so all agents can reach every gateway
  at the network level (NetworkPolicy cannot select per process).

## Hybrid: local triage, SaaS verdict

Set `models.local.*` as above and `models.byo.provider=anthropic` (no `baseUrl`). Triage stays in
the cluster and fails closed if the local model is down (`fallback: fail`); only the verdict input
goes to the provider. Both rules are rendered: a pod/namespace rule for the local model and the
external rule for the provider.

## Network egress

With `models.byo.networkPolicy.external` effective, the orchestrator pod may open TCP 443
(`port`) to `cidrs` (default `0.0.0.0/0`) except `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`,
`100.64.0.0/10`, `169.254.0.0/16` (cloud metadata), `127.0.0.0/8` and the IPv4
the API-server CIDRs (`network.apiServer.cidrs`, auto-detected). `external.mode` is a string enum: `auto` (default) is on for
`anthropic`/`openai` without a `baseUrl` and off otherwise; `on` / `off` force it. It is a string,
not a null tri-state, so it can be set and reverted with `--set` under `helm upgrade --reuse-values`
(Helm 3.16 drops `null` values before the reuse merge, so `=null` silently did nothing). The old
boolean `external.enabled` is removed: setting it fails the render with a message pointing at
`mode` (`true` is `on`, `false` is `off`, `null` is `auto`). When the rule is on, `cidrs` and
`additionalCIDRs` may not both be empty (an empty list would allow every destination), so the
render fails. `additionalCIDRs` adds ipBlocks without
`except` (for example a private egress proxy). Replace `cidrs` with the provider's published
ranges for a tight allowlist; ranges change, so the chart does not pin them.

Core NetworkPolicy cannot match hostnames. For FQDN pinning use your CNI (examples are not rendered
by the chart; adapt labels and namespaces):

```yaml
# Cilium: not rendered by the chart
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
metadata: { name: orbital-model-fqdn, namespace: orbital }
spec:
  endpointSelector: { matchLabels: { app: orchestrator } }
  egress:
    - toFQDNs: [{ matchName: api.anthropic.com }]
      toPorts: [{ ports: [{ port: "443", protocol: TCP }] }]
```

```yaml
# Calico: not rendered by the chart
apiVersion: projectcalico.org/v3
kind: NetworkPolicy
metadata: { name: orbital-model-fqdn, namespace: orbital }
spec:
  selector: app == 'orchestrator'
  types: [Egress]
  egress:
    - action: Allow
      protocol: TCP
      destination: { domains: [api.anthropic.com], ports: [443] }
```

The policy selects the whole pod, so the `server` container shares this egress. Some CNIs do not
enforce NetworkPolicy at all.

## What leaves your cluster

With a SaaS provider and no local model, triage input and verdict input go to that provider: pod
specs (including annotations), events, deployments, RBAC objects and pod logs. `redactSecrets()`
covers pod logs only and is best-effort; annotations, events and environment values are not
redacted. Verdict evidence is also stored locally in the hash-chained evidence log. The provider's
retention and training policies apply to what it receives. Choosing a SaaS provider without a local
endpoint is the operator opt-in for this; keep `models.local` to keep triage data in the cluster.

## Cost

Each run logs an estimated cost and each finished scan reports `estimatedUsd`, `spentTodayUsd` and
`dailyCapUsd` in its status (and logs `[scan] finished: est. cost ...`). The daily cap defaults to
`orchestrator.maxUsdPerDay: 5` and the per-run cap to `maxUsdPerRun: 5`; the estimate prices triage
at the verdict rate, so it errs high. Orbital registers current Anthropic prices at startup;
override the byo model price with `models.byo.pricing.inputUsdPerMtok` / `outputUsdPerMtok`.
Every model request (local tier, OpenAI, OpenAI-compatible and Anthropic) carries at least 16000 max
tokens so adaptive thinking cannot truncate the JSON answer; a reply still cut off at max_tokens fails
with the cause "the model output was cut off at max_tokens". Spend is bounded by the caps, with two known overshoot margins:

- `maxUsdPerRun` is checked once per investigation (BudgetGate), so one investigation can overshoot
  it by up to N model calls, each of which can now emit up to 16000 output tokens.
- `maxUsdPerDay` is checked before each investigation, so the daily cap can be overshot by at most
  one investigation.

When several namespaces are watched (the default), reaching `maxUsdPerRun` in a run is a normal
deferral, not a failure: the rest of that run's namespaces and kinds wait for the next scan, nothing is
recorded as an Inconclusive verdict or sent to Slack or the webhook, and the orchestrator log shows one
line (`run budget reached; deferred N namespace(s) and M kind(s) to the next tick`). The least recently
visited namespaces go first, so every namespace is reached over successive scans; the status page says the
last scan covered part of the watched namespaces. With a single `namespace.watch`, a run that hits the cap
still records Inconclusive verdicts as before. The daily cap is unchanged.

The `server` container shares the orchestrator pod and therefore its TCP 443 egress rule. There is
no SSRF primitive in `server` today; moving it into its own Deployment (so it gets no external
egress) is a tracked follow-up (todo.md).

## First-install troubleshooting

Investigations that fail to run are recorded as Inconclusive verdicts with one of these fixed causes (a multi-namespace run that only reaches its per-run spend cap is deferred, not recorded):

- `no model API key is configured (set models.byo.existingSecret or models.byo.apiKey)`: the Secret
  is missing, empty or still the placeholder. Check the Secret name and key (`api-key` by default,
  or `models.byo.existingSecretKey`). The pod does not crash.
- `the model provider rejected the credentials`: wrong or revoked key, or a key for another provider.
- `the model endpoint is unreachable`: DNS, a blocked egress path, or a CNI that enforces the
  policy differently than expected.

Check what the orchestrator thinks it is using (the key is never printed):

```bash
kubectl -n orbital logs deploy/orchestrator -c orchestrator | grep 'models:'
```
