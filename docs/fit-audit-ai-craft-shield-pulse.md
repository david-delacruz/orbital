# Orbital — Fit Audit of `ai-craft`, `shield` and `pulse`

**Date:** 2026-09-08 · **Scope:** what Orbital v1 can borrow from three existing repos without coupling them to it, and without piling on dependencies. · **Status:** proposal for decision.

## 0. What Orbital v1 needs (the yardstick)

Everything below is scored against the v1 direction already agreed: one Kubernetes cluster, Helm install, read-only agents running in orbits (workloads, network, identity, posture), an orchestrator that correlates findings, local SLM triage plus a BYO large model, and explained verdicts (what happened, timeline, linked evidence, what was checked and ruled out, recommendation with blast radius) surfaced in a central orbital UI. Sell the security constellation first; expose the agent platform later.

That decomposes into ten capabilities, which is the row set used in every table in this document:

| # | Capability | v1? |
|---|---|---|
| C1 | LLM client: local SLM (OpenAI-compatible endpoint) + BYO frontier model, tool calling, streaming | yes |
| C2 | Agent loop with tool registry, budget and context gates, read-only enforcement | yes |
| C3 | Orchestrator: fan-out to orbit agents, correlate, produce one verdict | yes |
| C4 | Verdict model and tamper-evident evidence chain | yes |
| C5 | Policy over agent behaviour (what tools, what egress, what needs approval) | yes (read-only) |
| C6 | Observability of the agents themselves: tokens, cost, stuck loops, Prometheus/OTel | yes |
| C7 | Verdict delivery: Slack, webhook, email, SIEM | Slack + webhook |
| C8 | Orbital UI backend (event stream to the control room) | yes |
| C9 | In-cluster execution of agents (pods, RBAC, egress) | yes, via Helm |
| C10 | Evaluation harness: planted incidents, recall, verdict quality; adversarial testing of the agents | dev-time |

Two constraints frame every verdict: the existing repos must stay independent of Orbital (no reverse dependency, no "Orbital mode" flags in them), and Orbital must not accumulate dependencies it does not use. The audit therefore uses four outcomes per package: **Depend** (pin a published version), **Extract** (copy a small, stable slice into Orbital and own it), **Pattern** (re-implement, using the repo as the reference design), **Out** (no fit for v1).

## 1. Summary verdict

Orbital should be a TypeScript runtime that takes exactly three runtime dependencies from your own work — `@ai-craft/agent-llm`, `@ai-craft/agent-observer`, and `shield`'s `audit-log` — extracts two small slices (`agent-loop`'s trust and gate primitives, `shield`'s evaluator) into its own tree, and treats `pulse` purely as a design reference. Everything else in the three repos is either coding-agent specific, SaaS-plumbing specific, or reputation-domain specific, and pulling it in would import the very coupling you want to avoid.

The single most important precondition is language: `ai-craft` and `shield` are TypeScript, `pulse` is Python. Reuse of code is only real if Orbital's agent runtime is TypeScript. If you had been leaning toward Python for the runtime, the honest result of this audit is that nothing from `ai-craft` or `shield` transfers as code, only as patterns, and the reuse argument for Orbital shrinks to `pulse`'s provider chain and alert dispatcher.

## 2. `ai-craft` (monorepo, 19 packages, pnpm/Nx, last commit 2026-08-28)

Packages are published under `@ai-craft/*` on npm (verified: `agent-llm` 0.1.1, `agent-observer` 0.1.0, `agent-loop` 0.1.1, `sandbox` 1.0.0), which is what makes **Depend** viable here: Orbital can pin versions and the monorepo never has to know Orbital exists. Note the local tree is ahead of npm for `agent-observer` (0.2.0 local vs 0.1.0 published) and `agent-loop` (0.2.0 vs 0.1.1), so a publish pass precedes any Orbital consumption.

| Package | Fit | Verdict | Why |
|---|---|---|---|
| `agent-llm` | C1 | **Depend** | Multi-provider `LLMClient` (Anthropic, OpenAI-compatible with `baseUrl` → vLLM/Ollama for the local SLM, Azure Foundry), tool spec conversion, prompt-cache markers, `createFake` for tests, model profiles registry. ~1.6k LOC, 4 deps. This is the best single fit in the three repos. |
| `agent-observer` | C6 | **Depend** | Zero dependencies. `EventBus` + `RunSession`, sinks for Prometheus, OTel, HTTP, alerts, archive; analyzers for stuck loops and anomalies; cost map with `computeCost`. Orbital agents need exactly this to be observable in-cluster, and the Prometheus exporter is the one Helm users expect. |
| `agent-loop` | C2 | **Extract** (≈500 LOC) | `ToolRegistry` + `TrustedToolRegistry` with principal-scoped `ApprovalPolicy` and a fail-closed approval timeout, `BudgetGate`, `ContextGate`, `compactMessages`. This is precisely the read-only-with-approval shape Orbital needs. But the package drags `code-graph`, `memory`, `tokentracker`, `typescript` and `fast-glob`, and its tools are file/patch/bash for coding agents. Copy the registry/trust/budget/context-gate files; do not depend. Alternative worth considering: split them out of `ai-craft` into an `@ai-craft/agent-core` with zero deps, which improves `ai-craft` on its own merits, and then Depend. |
| `agent-workflow` | C3 | **Pattern** | The `WorkflowEngine`, `TaskGraph` and append-only JSONL `events` are general, but the workflows (build/debug/review/plan) and gates are coding-specific and it depends on `agent-loop`. The orchestrator should reuse the shape (phases, gates with `GateVerdict`, event log) and nothing else. |
| `evals` | C10 | **Depend (dev)** | Rubric runner, deterministic scoring, cost accounting. Use in Orbital's CI to score verdicts against planted incidents. Dev dependency only. |
| `agent-probe` | C10 | **Depend (dev)** | Agent-to-agent pentest harness. Orbital's workloads agent reads pod labels, annotations and logs, which are an attacker-writable prompt-injection surface; this harness is how you prove the agents do not follow instructions found there. |
| `sandbox` | C9 | **Out (v1)**, revisit for the platform phase | `KubernetesProvider` creates ephemeral pods and execs into them; Orbital v1 agents are long-lived Deployments installed by Helm with RBAC and NetworkPolicy doing the isolation. The declarative `SandboxPolicy` (fs/network allowlists) becomes relevant when Orbital hosts third-party agents later. |
| `memory` | C3/C4 | **Out (v1)** | Git-backed memory with consolidation. A "seen this before" case memory is a plausible v2 feature for verdicts; not needed to ship v1. |
| `tokentracker` | C6 | **Out** | Overlaps with `agent-observer`'s cost accounting; taking both is double bookkeeping. |
| `app-runtime` | — | **Out** | Per-project provisioning, warm pools, `better-auth`. PaaS concerns. |
| `craftflow-dashboard`, `conductor-ui`, `agent-panel` | C8 | **Pattern** | All three use raw Node HTTP + SSE + React/Vite. The SSE event-stream backend is the right shape for the orbital view; the UI itself must be new (different domain, different aesthetic). |
| `code-graph`, `brain`, `repo-conductor`, `agent-cli`, `agent-bench`, `observability-py`, craftflow plugin, tools | — | **Out** | Coding-agent tooling. |

Dependency accounting if you follow this: two runtime packages (`agent-llm` with 4 transitive deps, `agent-observer` with 0), two dev packages. `@ai-sdk/azure` and `ai` arrive with `agent-llm` and go unused by Orbital; acceptable at 4 deps, but worth a look at making Foundry an optional peer in `agent-llm` before Orbital pins it.

## 3. `shield` (monorepo, 19 packages + 6 apps, npm/Nx, last commit 2026-08-26)

`shield` is conceptually the closest repo to Orbital: policy declaration → deterministic compile → external enforcement, hash-chained audit, HITL. But nothing in it is published (`@shieldhq/*` and `@shield/*` both return 404 on npm), the scopes are mixed (32 references to `@shieldhq/`, 14 to `@shield/`), the compiler is plain JS with a misconfigured Nx test target, and the runtime story centres on an Express gateway of ~4.1k LOC that Orbital does not want. So **Depend is not available today**; the choice is Extract or publish-first.

| Package | Fit | Verdict | Why |
|---|---|---|---|
| `audit-log` | C4 | **Extract now, Depend once published** | ~450 LOC, one real dep (`json-canonicalize`). SHA-256 hash-chained JSONL store, `AuditLogger`, `exportEvidence`. This is the evidence chain behind every Orbital verdict, and it is what an EU-regulated buyer will ask to see. Publishing `@shieldhq/audit-log` is the cleanest path and also a good thing for `shield`. |
| `evaluator` (+ `policy-schema`, `decision-block`) | C5 | **Extract** (≈470 LOC total) | `PolicyEvaluator` over a compiled `PolicyArtifact` with `block / require_approval / log / allow` and threat categories (prompt_injection, data_exfiltration, credential_access, privilege_escalation…) that map directly onto what an Orbital agent must never do. Wire it as the `ApprovalPolicy` inside the extracted `TrustedToolRegistry`: `agent-loop` gives the enforcement point, `shield` gives the decision. |
| `hitl` | C5 | **Out (v1)**, Extract in v2 | ~250 LOC, zero deps, fail-closed approval broker with webhook sink. Not needed while agents are read-only; becomes the approval path when recommendations can be applied. |
| `policy-signing` | C5/C9 | **Out (v1)** | Ed25519 signing of policy artifacts, tool-manifest attestation, agent identity. A strong regulated-buyer feature (signed Helm-shipped policy, attested agent identities) for v1.x, not v1.0. |
| `integrations` | C7 | **Pattern** | SIEM exporters, Slack/Teams, Jira exist, but the package depends on `evaluator`, `decision-block` and `analytics`. Re-implement Slack/webhook for v1 (small), and lift the SIEM exporter shapes when a buyer asks for Splunk/Sentinel. |
| `mcp-proxy` | C5 | **Decision point** | 1.7k LOC, MCP SDK deps. Only relevant if Orbital agents reach Kubernetes through MCP servers. If tools are in-process (recommended for v1: fewer moving parts, one RBAC identity per orbit), the proxy is unnecessary and `TrustedToolRegistry` + `evaluator` is the enforcement point. |
| `compiler` | C5 | **Out (v1)** | SHIELD.md → JSON. Orbital's v1 policy is a Helm `values.yaml`; a markdown policy front-end is a later UX. Also plain JS with a broken test target. |
| `gateway`, `analytics`, `auth`, `policy-manager`, `policy-editor`, `migrators`, `ide-*`, `ci-scanner`, `ci-init`, `web-dashboard`, `landing`, `cli` | — | **Out** | Product surface of `shield` itself. |

One conceptual borrow that costs no code: `shield`'s scope vocabulary (`tool.call`, `network.egress`, `secrets.read`, `database.access`) and its "block > require_approval > log" priority are a good starting schema for Orbital's own agent policy, and reusing the vocabulary keeps a future `shield`-for-Orbital integration trivial.

## 4. `pulse` (Python, ~18.7k LOC in `src/`, last commit 2026-09-07)

Different language, different domain. Nothing transfers as code into a TypeScript Orbital, and the Python packages are tied to reputation models (`DRISnapshot`, `MentionSummary`, brands, keywords). Its value is that it is a working, shipped instance of the same pipeline shape Orbital needs: scheduled collectors → scoring → crisis detection → alert dispatch → narrative report, with a local-model-first inference chain. Four patterns are worth lifting deliberately:

| Module | Fit | Verdict | What to lift |
|---|---|---|---|
| `reporting/inference_providers.py` | C1 | **Pattern** | `build_provider_chain`: Ollama first at cost 0, fall back to Claude Haiku, and a separate Sonnet provider for the heavy sections. This is the local-SLM-triage-then-BYO-model routing rule Orbital wants, already with cost tracking per call. Encode the same chain on top of `agent-llm`. |
| `crisis/engine.py` + `velocity/detector.py` | C3 | **Pattern** | `CrisisDetectionEngine.evaluate` combines a velocity component and a risk component and emits a `trigger_reason` string. Same shape as "auth failures spiked on this identity while a new privileged binding appeared". Small, portable, and the `build_trigger_reason` habit is a seed for explained verdicts. |
| `alerts/channels.py` + `dispatcher.py` | C7 | **Pattern** | `NotificationChannel` protocol with Email, Slack, Webhook implementations and a dispatcher. Copy the interface for Orbital's verdict delivery. |
| `reporting/generator.py` + `narrative_generator.py` | C4 (later) | **Pattern** | Jinja → HTML → PDF via Playwright, sectioned narratives with per-section cost. A weekly posture report or per-incident PDF is a realistic Orbital deliverable for compliance teams; do it the same way when it comes. |

Everything else (ingestion collectors, scoring index, orders, free scan, Stripe, dashboard) is **Out**. Keep `pulse` completely independent; do not even share a utilities package.

## 5. Consolidated map

| Capability | Source | Mode | Est. LOC touching Orbital |
|---|---|---|---|
| C1 LLM client | `@ai-craft/agent-llm` | Depend | 0 (config + provider chain ≈100) |
| C2 Agent loop, trust, gates | `ai-craft/agent-loop` | Extract | ≈500 |
| C3 Orchestrator | `agent-workflow` engine shape; `pulse` crisis engine | Pattern | new |
| C4 Verdict + evidence chain | `shield/audit-log` | Extract → Depend | ≈450 |
| C5 Agent policy | `shield/evaluator` (+schema, decision-block) | Extract | ≈470 |
| C6 Agent observability | `@ai-craft/agent-observer` | Depend | 0 (sink wiring ≈50) |
| C7 Delivery | `pulse` alerts, `shield/integrations` | Pattern | ≈200 |
| C8 UI backend | `craftflow-dashboard` SSE shape | Pattern | new |
| C9 In-cluster | Helm + RBAC + NetworkPolicy | new | new |
| C10 Evals / red team | `@ai-craft/evals`, `@ai-craft/agent-probe` | Depend (dev) | 0 |

Net: 2 runtime deps + 2 dev deps from your own registry, ≈1.4k LOC extracted and owned by Orbital, and zero changes required inside `ai-craft`, `shield` or `pulse`. The extractions are deliberate: they are small, stable, and owning them is cheaper than inheriting the packages' unrelated dependency trees.

## 6. Risks and things that would change the verdict

The extracted slices will drift from their sources. That is the accepted cost of independence; note the source commit in each extracted file's header so a later re-sync is a diff, not archaeology.

`agent-llm` is versioned 0.1.x and described as "for `@ai-craft/sandbox` agents". Before Orbital pins it, treat its `LLMClient`/`ChatRequest`/`ToolSpec` types as the public contract and give the package a 0.2.0 that commits to them. Orbital becomes its second consumer, which is exactly the pressure that makes an SDK real.

`shield` needs a publishing pass to be a dependency at all; unify the scope (`@shieldhq/`), fix the compiler test target, and publish `audit-log` first. If that pass is not worth doing now, Extract is fine and the audit-log code is small enough to own.

If Orbital's runtime ends up in Python (for example to reuse `pulse` more directly or to sit closer to ML tooling), everything in sections 2 and 3 becomes Pattern only; `pulse` moves to Extract for the provider chain, alert channels and crisis engine; and `agent-llm`'s role is taken by a thin Python client. This is the one decision that reshapes the whole table, so settle it first.

## 7. Suggested order

Decide the runtime language. Publish `agent-observer` 0.2.0 and `agent-llm` 0.2.0 from `ai-craft` (or accept 0.1.x for now). Scaffold Orbital with the two runtime deps and the three extractions (`trust`/`gates`, `audit-log`, `evaluator`). Build the workloads orbit first as the proof of the whole chain: policy-gated read-only tools → observed run → hash-chained verdict → SSE to the UI → Slack. Only then add the other three orbits, and only then wire `evals` and `agent-probe` into CI with planted incidents and planted prompt injections.
