# Phase 4 (Server, UI, Helm) Design

## Purpose

Ship the last leg of `plan_v1.md`'s v1: `packages/server` (HTTP + SSE API), `packages/ui` (dark control-room), and `charts/orbital` (Helm chart) — turning Phase 0-3's evidence log, workloads orbit, and orchestrator into something a human can `helm install` and watch.

## Users

Whoever runs `helm install orbital` against their own cluster and opens the control room — internal SRE/security team, per the project's own framing (verdicts instead of alerts).

## Success Criteria (verbatim from `plan_v1.md` Phase 4 accept line)

- [ ] `helm install orbital charts/orbital` on `kind` brings up the stack
- [ ] The UI shows the workloads orbit live and a planted incident's verdict within one scheduling interval
- [ ] `helm lint` and a `kubeconform` check pass
- [ ] RBAC verified with `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads` showing no write verbs

## Constraints

- TypeScript, Node 22, pnpm workspaces, vitest — no Nx (orbital/CLAUDE.md).
- Any new runtime dependency needs a `docs/decisions/` ADR naming the rejected alternative(s) (orbital/CLAUDE.md hard rule) — applies to the server framework decision below.
- Agents stay read-only; this phase adds no new agent-facing tool, so `TrustedToolRegistry`/RBAC rules are unaffected in application code, but the Helm chart's own K8s RBAC (ServiceAccount + Role) must independently enforce `get/list/watch` only, per-orbit.
- `packages/server` and `packages/ui` currently contain only placeholder `README.md` files — this phase builds both from scratch. `charts/orbital` does not exist yet.

## Out of Scope

- A second orbit (Identity/Network/Posture) — not built through Phase 3, so not renderable as real data. See Decision 1.
- Any change to `../ai-craft`, `../shield`, `../pulse`.
- `packages/core` follow-ups already deferred in project memory (verdict-log.spec.ts timeout, `PrometheusExporter` HTTP-listener leak, verdict-ID collision suffix) — real risks, but not gating Phase 4's own accept lines; the `PrometheusExporter` leak is worth a design note below since Helm makes the orchestrator's `setInterval` scheduler run continuously for the first time.

## Screen field specs (source of truth for API/UI shape)

- `docs/screens/verdict-detail-fields.md` — verdict-detail screen (extracted Phase 1).
- `docs/screens/orbital-view-fields.md` — orbital/satellite view (extracted this phase from the same design canvas, artboard `Main.dc.html`; was missing until now).

## Decisions Resolved This Session

**1. Unbuilt orbits in the orbital view — show only Workloads.**
The design canvas's `Main.dc.html` artboard shows 4 orbit nodes (Identity, Workloads, Network, Posture) ringing the core. Only `packages/orbit-workloads` exists through Phase 3. Per user decision: render only the real Workloads orbit node; do not fabricate placeholder nodes for orbits that don't exist. The orbital-view layout (rings, core, correlation lines, verdicts panel, weekly-report card) still follows `orbital-view-fields.md`, just with a single orbit node instead of four. Revisit this rendering choice if/when a second orbit is ever built.

**2. Server framework — NestJS.**
User's explicit choice for `packages/server`'s 2 REST routes (`/api/verdicts`, `/api/verdicts/:id`) plus the `/events` SSE stream. This is a new runtime dependency (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express` or `-fastify`, plus `reflect-metadata`/`rxjs` as NestJS's own required peers) — **the plan must add a `docs/decisions/` ADR entry naming the rejected alternatives** (Node's built-in `http` module — zero-dependency but more boilerplate for routing/validation at this route count; Fastify — lighter footprint, native SSE support via plugin; Express — most common but no built-in structure). Default to NestJS's Express HTTP adapter unless the plan finds a concrete reason to prefer the Fastify adapter (e.g. SSE ergonomics).

## Architecture

- `packages/server`: NestJS app exposing `GET /api/verdicts` (list, reading from the evidence-log store), `GET /api/verdicts/:id`, and `GET /events` (SSE — orbit status changes and new-verdict events, per `plan_v1.md`'s own Phase 4 text). Reads the same `JsonlAuditStore` the orchestrator already writes to; does not duplicate write logic.
- `packages/ui`: React + Vite control room, two screens (orbital view, verdict detail) per the two field-spec docs above. Fetches initial state from the REST routes, subscribes to `/events` for live updates.
- `charts/orbital`: Helm chart with two Deployments (orchestrator, orbit-workloads), one ServiceAccount + Role (`get/list/watch` only) per orbit, a NetworkPolicy allowing only the API server and the two model endpoints (`models.local`, `models.byo`), and a `values.yaml` exposing `models.local`, `models.byo`, `policy`, `delivery`.

## Data Flow

Orchestrator (`packages/orchestrator`, built Phase 3) already appends verdicts to the hash-chained evidence log on its own schedule. `packages/server` reads that same log (never writes to it) to serve REST + SSE. `packages/ui` is a pure client of `packages/server` — it has no direct cluster or evidence-log access.

## Error Handling

- SSE client disconnect/reconnect: standard EventSource retry: no server-side special-casing beyond keeping the connection cheap to reopen.
- `/api/verdicts/:id` for an unknown id: 404, no verdict data leaked in the error body.
- Evidence-log read failures on the server: surfaced as a 500, logged with context — mirrors the "never swallow, always structured" pattern already used in `packages/orchestrator`'s `run.ts`.

## Testing Strategy

- vitest unit tests for the 3 server routes against a fixture evidence log.
- Real `kind` cluster exit gate (same pattern as Phases 2-3): `helm install` on `kind`, plant an incident, confirm the UI-facing API surfaces its verdict within one scheduling interval, `helm lint` + `kubeconform`, and the `kubectl auth can-i --list` RBAC check — all 4 are the plan's own accept lines, each needs an independently reproducible command.

## Observability

- Reuse `packages/core`'s existing `createRunObserver`/`PrometheusExporter` wiring from Phase 3 — no new observability surface needed for Phase 4's own accept lines. Flag (not fix, per Out of Scope) that Helm running the orchestrator's `setInterval` scheduler continuously for the first time makes the already-known `PrometheusExporter`-listener-per-tick leak a live production concern, not just a theoretical one.

## Questions Resolved

- Q: How should the Phase 4 UI render orbits that don't exist yet (Identity/Network/Posture)?
  A: Show only the real Workloads orbit node — no fabricated placeholders.
- Q: What HTTP framework should `packages/server` be built on?
  A: NestJS (user's explicit choice) — plan must add a `docs/decisions/` ADR naming the rejected alternatives (raw Node `http`, Fastify, Express).
