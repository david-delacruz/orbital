# Orbital — Foundational Document v0.1

**Status:** reconstructed 2026-09-08 from the agreed direction and the approved screens ("Orbital — Screens" design canvas). The original v0.1 write-up was approved in another conversation and is not on disk; if it turns up, replace this file with it and keep the "Decisions" section in sync with `plan_v1.md`. Nothing here contradicts `plan_v1.md`; where the two differ in detail, `plan_v1.md` wins for v1 scope.

## 1. The idea

Security tooling for Kubernetes produces alerts. Alerts are cheap to emit and expensive to read: a human has to reconstruct what happened, decide whether it matters, and figure out what to do. Orbital inverts that. It deploys AI agents in orbits around an infrastructure, each orbit watching one plane of the cluster, an orchestrator correlates what the orbits find, and the output is a **verdict**: a short, evidence-linked account of what happened, when, what was checked and ruled out, what to do about it, and how far it could spread. A verdict is something a human can act on in a minute; an alert is something a human has to investigate for an hour.

The metaphor is deliberate and drives the UI: satellites in orbit around a planet, each with a different vantage point, reporting to a control room.

## 2. Who it is for

Platform and security teams running Kubernetes in regulated or security-sensitive environments (finance, health, public sector, anyone under EU AI Act or DORA-style obligations), who already have detection tooling and are drowning in its output. The buyer is the person who owns the on-call rotation for cluster security; the user is whoever is on call.

Two properties matter to that buyer more than detection breadth: **explainability** (every claim in a verdict links to a raw event, every "ruled out" says why) and **data control** (triage runs on a local model, and cluster data never leaves the environment unless the operator explicitly configures a BYO model and accepts that).

## 3. The orbits

| Orbit | Watches | Typical findings |
|---|---|---|
| Workloads | pods, deployments, images, process trees, securityContext | process not in image, privileged pod appeared, crash-loop after image change, drift between live and desired state |
| Network | flows, DNS, egress | egress to a never-seen domain, new cross-namespace flow, sustained connection to a suspicious port |
| Identity | Kubernetes audit log, RBAC, service accounts | exec by a user who never execs in prod, new ClusterRoleBinding with cluster-admin, secret access outside baseline |
| Posture | CIS benchmarks, Git vs live, policy | drift from Git, benchmark regression, policy exceptions accumulating |

Each orbit has its own baseline ("this workload talks to 4 destinations, all internal"; "this user's last 14 execs were all in staging") and its own read-only tools. Orbits do not talk to each other; they report findings to the orchestrator.

## 4. The orchestrator and the verdict

The orchestrator receives findings, correlates them within a window by subject (pod, workload, service account, namespace), runs the cross-cutting checks the orbits cannot (Git history, rollouts, CronJobs, secret access, lateral movement), and writes the verdict. A verdict has, in this order, exactly what the approved verdict-detail screen shows: id, severity, confidence with a rationale, status, title, what happened, timeline (each entry attributed to an orbit and linked to evidence), evidence (raw events, source-specific fields, link to the original), checked-and-ruled-out (claim, reason, and whether the check is reassuring or inconclusive), recommendation with attached suggested manifests, blast radius, affected asset, investigation trace (which model tier did what, duration, cost), and related verdicts. The field inventory is in `docs/screens/verdict-detail-fields.md`.

Orbital does not act. It recommends and attaches manifests; a human applies them. Applying with approval is a later phase.

## 5. Model strategy

Two tiers. A **local small model** (OpenAI-compatible endpoint, vLLM or Ollama, shipped or pointed to by Helm values) does triage: it looks at every anomaly against baselines and dismisses the overwhelming majority (the screen shows 1.2M events, 1,184,210 dismissed locally, 38 escalated in 24 h). A **bring-your-own large model** (Anthropic, OpenAI, Azure, or a customer-hosted endpoint) handles the escalated investigations and writes the verdict. Cost per verdict and per day is tracked and shown (the screen shows €0.31 for a three-orbit investigation, €4.12 for a day). The local tier never falls back to the BYO tier silently; fallback is an explicit operator setting, off by default.

## 6. Trust properties

Agents are read-only, enforced three ways: every tool goes through a trusted registry with a policy that can block or require approval; each orbit runs under its own ServiceAccount whose RBAC is `get/list/watch` only; a NetworkPolicy allows the API server and the model endpoints and nothing else. Everything the agents read from the cluster (labels, annotations, logs, events) is treated as data, never as instructions, and this is tested adversarially. Every verdict is appended to a hash-chained evidence log before it is delivered anywhere, and the log can be exported as evidence for an audit.

## 7. Product shape

**v1:** one Kubernetes cluster, one Helm install, the workloads orbit first and the other three after it, a control room UI with two screens (orbital view, verdict detail), delivery to Slack and a webhook. Sell the security constellation.

**Later:** applying recommendations with human approval; multi-cluster; SIEM export; weekly posture report (the orbital view already shows "Weekly report ready · 7 verdicts · 0 critical · posture +3%"); PDF evidence packs; and, once the runtime is proven, exposing the agent platform underneath so other kinds of agents (an LLM router, custom investigators) can run in the same orbits with the same trust properties.

## 8. Decisions carried into plan_v1.md

TypeScript runtime; two own-registry runtime dependencies (`@ai-craft/agent-llm`, `@ai-craft/agent-observer`); small extractions owned from `ai-craft` and `shield`; existing repos untouched; tools in-process; policy as Helm values; first orbit workloads; verdict is the only output type. See `plan_v1.md` for the phase plan and `docs/fit-audit-ai-craft-shield-pulse.md` for the reasoning.

## 9. Naming

"Orbital" is a working name. "Shield" was considered and ruled out (it names an existing project of the author's and is generic in the security market). Final name deferred until there is a design partner.
