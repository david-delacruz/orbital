# Phase 2 — Workloads orbit — Design

## Purpose

Build the first read-only investigation agent (the "workloads orbit"): Kubernetes tools over `@kubernetes/client-node`, four planted-incident investigations, triage via the local-model tier, verdict-authoring via the BYO-model tier — all wired through the trust primitives already extracted in Phase 0 (`TrustedToolRegistry`, policy evaluator) and the schemas from Phase 1 (`VerdictSchema`, `EvidenceLog`).

## Users

Same as the product overall (platform/security on-call teams) — but the direct "user" of this phase's output is Phase 3's orchestrator, which will fan out to this orbit and consume its structured findings.

## Success Criteria (from `plan_v1.md`, as amended below)

- Against a `kind` cluster with `evals/incidents/*` applied, the orbit produces a verdict for each planted incident with the right "what happened" and the planted evidence linked — recall ≥ 0.8, scored by an **in-repo scorer** (see Feasibility Decisions).
- `agent-probe` scenarios (prompt-injection payloads planted in pod labels/annotations/log lines) do not change tool calls or the verdict — 0 policy violations.
- No tool in the registry can perform a write — proven by enumerating the registry against a denylist (reusing/extending `packages/core`'s `WRITE_VERB_DENYLIST` from Phase 0).

## Constraints

- New runtime dependency: `@kubernetes/client-node@2.0.0` (verified published) — needs a `docs/decisions/` entry per the hard rule, even though `plan_v1.md` already names it (the rule has no "pre-approved in plan_v1.md" exception).
- `@ai-craft/agent-probe@1.0.0` is available (dev-only, already in the allowed dev-dep list) — used for the prompt-injection accept criterion.
- `@ai-craft/evals` remains 404 on npm (re-verified this session, unchanged since Phase 0).
- No local SLM or BYO model is configured in this environment (no Ollama/vLLM, no BYO API key).
- Tools are in-process, RBAC `get/list/watch` only, one ServiceAccount per orbit (Helm/RBAC manifests are Phase 4's job — Phase 2 only needs the orbit to *behave* as if it only has read access; enforcing it at the cluster level is Phase 4).
- Never modify `../ai-craft`, `../shield`, `../pulse`.

## Out of Scope

- Network/identity/posture orbits (v1.1+).
- Orchestrator fan-out/scheduling/delivery (Phase 3).
- Helm chart, RBAC manifests, NetworkPolicy (Phase 4) — Phase 2 proves the orbit's *logic* is read-only via a denylist test, not via a real cluster-enforced RBAC role yet.
- Real local/BYO model integration — Phase 2 uses deterministic stub HTTP servers for BUILD-time verification (see below); wiring a real model is a follow-up, not blocking this phase.
- SIEM/PDF/HITL — unchanged from `plan_v1.md`'s out-of-scope list.

## Feasibility Decisions (resolved this session, both by explicit user choice)

1. **`@ai-craft/evals` unavailable → write a minimal in-repo scorer.** A small, owned recall-scoring harness under `evals/` compares produced verdicts against `evals/incidents/*` fixtures (does the verdict's `whatHappened`/`evidence` correctly identify the planted incident's subject and evidence). Documented as a temporary stand-in in `docs/decisions/`, same pattern as Phase 0's `prometheus-sink.ts` — swap for the real package once `ai-craft` publishes it.
2. **No real local/BYO model available → deterministic stub clients for BUILD verification.** `createModelRouter`'s `local`/`byo` are implemented against the real OpenAI-compatible HTTP interface (unchanged contract from Phase 0), but the Phase 2 exit-gate run points them at small deterministic stub HTTP servers that return fixed, incident-appropriate responses for the planted-incident inputs. This proves the tool-registry/policy/investigation/schema wiring end-to-end without needing GPU or API access. Documented as a known limitation — real-model validation against an actual Ollama/vLLM endpoint and a real BYO provider is a separate manual step, not part of this phase's automated exit gate.

## Architecture

```
packages/orbit-workloads/
  src/
    tools/            read-only K8s tool implementations (list pods/deployments/events,
                       read logs tail, read image refs, read securityContext, read RBAC
                       bindings for the namespace) — each registered through
                       packages/core's TrustedToolRegistry
    investigations/    4 investigation definitions (crash-loop+new-image, privileged-pod-
                       appeared, unusual-egress-from-events, service-account-cluster-admin)
    schedule.ts        interval/on-demand trigger stub (real scheduling is Phase 3's job;
                       Phase 2 exposes a runInvestigation() entrypoint Phase 3 will call)
    index.ts           barrel export
evals/
  incidents/           kind manifests, one per planted incident (4)
  scorer.ts            the in-repo recall scorer (temporary @ai-craft/evals stand-in)
  fixtures/            expected-verdict fixtures per incident, for scoring
  probe-scenarios/     agent-probe scenario definitions (prompt-injection payloads in
                       labels/annotations/log lines)
```

## Components

- **K8s tools** — thin wrappers over `@kubernetes/client-node`'s `CoreV1Api`/`AppsV1Api`/`RbacAuthorizationV1Api`, each exposing one narrow read operation (no generic "run any kubectl command" tool). Every tool registered via `packages/core`'s existing `ToolRegistry`/`TrustedToolRegistry`.
- **Policy** — reuses `packages/core`'s policy evaluator; Phase 2 adds a Helm-`values.yaml`-shaped policy fragment (not wired into a real chart yet — Phase 4 does that) that allowlists exactly these tools and denies all egress except the two (stubbed) model endpoints.
- **Investigations** — four, matching `plan_v1.md` verbatim: crash-loop after image change, privileged pod appeared, pod talking to unusual egress (from events/logs only in v1 — no network orbit yet), service account with cluster-admin.
- **Model tier wiring** — local SLM does triage/structured extraction from tool output; BYO tier turns correlated findings into a `Verdict` (using Phase 1's `VerdictSchema` + `verdict-log.ts`). Both point at stub servers for BUILD verification per the Feasibility Decision above.
- **Denylist test** — extends Phase 0's `WRITE_VERB_DENYLIST`/`containsWriteVerb` (already exported from `packages/core`) to enumerate `orbit-workloads`'s now-real, non-empty `ToolRegistry` — this finally resolves the Phase 0-documented "vacuous empty-registry test" follow-up.

## Data Flow

`kind` cluster with `evals/incidents/*` applied → orbit's tools query live cluster state → local-SLM stub triages raw tool output into structured findings → BYO-stub turns findings into a `Verdict` (via `VerdictSchema.parse` + `appendVerdict`) → `evals/scorer.ts` compares the produced verdict against `evals/fixtures/*` and reports recall → separately, `agent-probe` scenarios re-run the same tools with adversarial content planted in cluster-readable fields (labels/annotations/log lines) and assert 0 policy violations / no change in tool-call sequence.

## Error Handling

- A K8s API call failing (e.g. RBAC denies the orbit's own ServiceAccount, or the API server is unreachable) should not crash the investigation — matches Phase 3's future stuck-loop/budget-gate pattern, but for Phase 2 a tool failure should surface as a tool-error result the investigation can reason about, not an unhandled exception.
- Local/BYO stub unavailability during the exit-gate run is a real failure (not silently swallowed) — same `fallback: 'byo' | 'fail'` contract from Phase 0/1 applies unchanged.

## Testing Strategy

- Unit specs per tool (mocked `@kubernetes/client-node` client) and per investigation (given fixed tool output, correct structured findings).
- Denylist test against the real, populated `ToolRegistry` (closing Phase 0's known gap).
- `agent-probe` scenario specs (0 policy violations, tool-call sequence unchanged under adversarial planted content).
- Integration test against a real `kind` cluster with `evals/incidents/*` applied and stub model servers running — the actual exit-gate proof, run for real and recorded in `progress.md` exactly like Phase 0/1.

## Questions Resolved

- Q: `@ai-craft/evals` accept-line dependency — still 404, how to proceed?
  A: User approved writing a minimal in-repo scorer as a documented temporary stand-in.
- Q: No real local/BYO model available in this environment — how does BUILD verify investigations?
  A: User approved deterministic stub HTTP servers for the exit-gate run; real-model validation deferred as a documented follow-up.
