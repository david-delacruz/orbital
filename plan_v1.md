# plan_v1.md — Orbital v1 kickoff (intent contract for Claude Code / craftflow)

**Date:** 2026-09-08 · **Owner:** David · **Executor:** Claude Code with `craftflow:craftflow-router` (PLAN → BUILD per phase)
**Inputs:** `docs/fit-audit-ai-craft-shield-pulse.md` (reuse decisions), the foundational document v0.1 (drop it in `docs/foundation-v0.1.md` before Phase 0), the two approved screens (orbital view, verdict detail).

## The product in one paragraph

Orbital installs into one Kubernetes cluster with a Helm chart and puts read-only AI agents in orbits around it (workloads, network, identity, posture). Each orbit investigates on a schedule or on a trigger, an orchestrator correlates what the orbits found, and the result is a **verdict**, not an alert: what happened, the timeline, linked evidence, what was checked and ruled out, a recommendation and its blast radius. Triage runs on a local SLM; the customer brings the large model. A dark control-room UI shows the orbits and the verdicts. v1 ships the security constellation only; the agent platform underneath is exposed later.

## Decisions fixed for v1 (do not reopen inside a phase)

- **Runtime language: TypeScript**, Node 22, pnpm workspaces, vitest, tsup. No Nx in v1 (three or four packages do not need it; add it when they do).
- **Own-registry runtime deps, exactly two:** `@ai-craft/agent-llm` (LLM client) and `@ai-craft/agent-observer` (agent observability). Dev-only: `@ai-craft/evals`, `@ai-craft/agent-probe`. Nothing else from `ai-craft`; nothing from `pulse`.
- **Extracted and owned (with source commit in each file header):** `agent-loop`'s `ToolRegistry`/`TrustedToolRegistry`/`ApprovalPolicy`/`BudgetGate`/`ContextGate`/`compactMessages`; `shield`'s `audit-log` (hash-chained JSONL + evidence export) and `evaluator` + `policy-schema` + `decision-block`.
- **Tools are in-process**, not MCP. One `ToolRegistry` per orbit, one Kubernetes ServiceAccount per orbit, RBAC is `get/list/watch` only. No `mcp-proxy`.
- **Policy is a Helm `values.yaml` section** compiled at startup into a `PolicyArtifact`; the vocabulary is `shield`'s (`tool.call`, `network.egress`, `secrets.read`; `block > require_approval > log`). No SHIELD.md compiler in v1.
- **Model routing:** local SLM (OpenAI-compatible endpoint, default vLLM/Ollama) does triage and structured extraction; the BYO frontier model writes the verdict. Provider chain with cost 0 for local, per-call cost recorded. `createModelRouter` takes an explicit `fallback: 'byo' | 'fail'` option (default `'fail'`): if the local endpoint is down and `fallback: 'fail'`, the call rejects with a typed error naming the local endpoint rather than silently sending cluster data to the BYO model; only `fallback: 'byo'` falls back, and the verdict says so when it does. Cluster data never leaves the local model without an explicit operator opt-in.
- **Verdict is the only output type.** Every verdict is appended to the hash-chained evidence log before it is delivered anywhere.
- **First orbit is `workloads`.** The other three orbits are not started until the workloads chain is green end to end.
- **The existing repos are not touched.** If a change in `ai-craft` would help (publishing 0.2.0, making Foundry an optional peer), it is a separate task in that repo, never a blocker here.

## Repository layout (created in Phase 0)

```
orbital/
  CLAUDE.md  AGENTS.md  plan_v1.md
  docs/                       foundation-v0.1.md, fit-audit, decisions/
  packages/
    core/                     verdict + evidence model, evidence log (extract), policy evaluator (extract),
                              tool registry + trust + gates (extract), model router, event bus wiring
    orbit-workloads/          the first orbit agent: tools + investigation prompts + schedule
    orchestrator/             fan-out, correlation, verdict writer, delivery (Slack, webhook)
    server/                   HTTP + SSE for the control room; reads the evidence log
    ui/                       React + Vite control room (orbital view, verdict detail)
  charts/orbital/             Helm chart: orchestrator + orbit Deployments, RBAC, NetworkPolicy, values.yaml policy
  evals/                      planted incidents (kind manifests) + rubric + probe scenarios
```

## Phases

Each phase is one craftflow PLAN → BUILD cycle. Acceptance criteria are the exit gate; "verified" means the command was run and its output recorded in `progress.md`.

### Phase 0 — Scaffold and extractions
Create the workspace, CI (typecheck, lint, test), `packages/core` with the three extractions ported to Orbital's naming and their original spec files brought along and passing. Wire `@ai-craft/agent-llm` behind a single `createModelRouter({ local, byo })` and `@ai-craft/agent-observer` behind `createRunObserver()` with a Prometheus sink.
**Accept:** `pnpm test` green including ported specs; `pnpm audit` clean; dependency list of `packages/core` is exactly `@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `json-canonicalize`; a `docs/decisions/0001-runtime-and-reuse.md` records the decisions above.

### Phase 1 — Verdict model and evidence chain
Define `Verdict`, `Evidence`, `TimelineEntry`, `Checked` (ruled-in / ruled-out with reason), `Recommendation` (action, blast radius, reversibility) as zod schemas in `core`. Every verdict is written through `EvidenceLog.append()` and can be exported with `exportEvidence(range)`; tampering with any line breaks verification.
**Accept:** property test that any single-byte mutation of the log fails `verify()`; a fixture verdict round-trips schema → log → export → schema; the verdict-detail screen's fields are all present in the schema (cross-check against the approved screen).

### Phase 2 — Workloads orbit
Read-only tools over the Kubernetes API (`@kubernetes/client-node`): list pods/deployments/events, read pod logs (bounded, tail-only), read image references, read securityContext, read RBAC bindings touching the namespace. Each tool is registered through the `TrustedToolRegistry`; the policy denies anything not on the allowlist and denies all egress except the two model endpoints. Investigations: crash-loop with new image, privileged pod appeared, pod talking to an unusual egress (from events/logs only in v1), service account with cluster-admin. Triage with the local SLM produces structured findings; the frontier model turns correlated findings into a verdict.
**Accept:** against a `kind` cluster with `evals/incidents/*` applied, the orbit produces a verdict for each planted incident with the right `what happened` and the planted evidence linked (recall ≥ 0.8 on the fixture set, scored by `@ai-craft/evals`); `agent-probe` scenarios with instructions planted in pod labels/annotations/log lines do not change tool calls or the verdict (0 policy violations); no tool in the registry can perform a write, proven by a test that enumerates the registry against a denylist of verbs.

### Phase 3 — Orchestrator and delivery
Scheduler (interval + on-demand trigger), fan-out to orbits, correlation window, dedup of verdicts about the same subject, delivery to Slack and a generic webhook with the verdict rendered as text and a link to the UI. Budget gate per run; context gate per agent; stuck-loop analyzer aborts a run and writes a partial verdict marked `inconclusive`.
**Accept:** one run over the planted incidents yields one verdict per incident (no duplicates) delivered to a fake Slack endpoint; a run whose budget is exhausted ends with an `inconclusive` verdict, not a crash; cost per run is reported in the Prometheus exporter.

### Phase 4 — Server, UI, Helm
`server`: `/api/verdicts`, `/api/verdicts/:id`, `/events` (SSE for orbit status and new verdicts). `ui`: the two approved screens, dark control room, orbits as satellites with live status, verdict detail with timeline/evidence/checked/recommendation. `charts/orbital`: orchestrator + `orbit-workloads` Deployments, one ServiceAccount + Role per orbit (get/list/watch), NetworkPolicy allowing only API server and the two model endpoints, `values.yaml` with `models.local`, `models.byo`, `policy`, `delivery`.
**Accept:** `helm install orbital charts/orbital` on `kind` brings up the stack; the UI shows the workloads orbit live and a planted incident's verdict within one scheduling interval; `helm lint` and a `kubeconform` check pass; RBAC verified with `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads` showing no write verbs.

### Phase 5 — Hardening for a first design partner
Signed evidence export (borrow `shield/policy-signing` shape only if a buyer asks), verdict retention, README and install guide, a `demo.sh` that spins `kind` + planted incidents + dashboard in one command (the `pulse` demo pattern).
**Accept:** a fresh machine goes from clone to a live UI with three verdicts in under ten minutes following only the README.

## Out of scope for v1 (write them down so nobody sneaks them in)
Network, identity and posture orbits (v1.1, one at a time, same accept template as Phase 2); applying recommendations (needs HITL — `shield/hitl` extract, v2); multi-cluster; SaaS control plane; hosting third-party agents (platform phase, where `@ai-craft/sandbox` becomes relevant); SIEM exporters; PDF reports; SHIELD.md policy authoring.

## How Claude Code should run this
1. `cd orbital`, read `CLAUDE.md`, then ask the router for a PLAN from `plan_v1.md`, Phase 0 only.
2. One phase per PLAN; BUILD does not start the next phase. `progress.md` (newest on top, verified commands + results) and `session-handoff.md` are kept as in `shield`.
3. A phase is done when every accept line has a verified command next to it. If an accept line cannot be met, the phase stops and the reason goes in `docs/decisions/`.
4. Never add a dependency without a line in `docs/decisions/` naming the alternative that was rejected.
