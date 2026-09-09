# 0004 — NestJS for packages/server

Status: accepted, 2026-09-09.

## Context

`plan_v1.md` Phase 4 requires `packages/server` to expose `GET /api/verdicts`, `GET
/api/verdicts/:id`, and `GET /events` (SSE) — 2 REST routes plus one long-lived streaming route,
read-only against the existing `@orbital/core` `JsonlAuditStore`. The user explicitly chose
NestJS for this package. NestJS is not currently a dependency anywhere in this repo, and it pulls
in `@nestjs/core`, `@nestjs/common`, an HTTP adapter package, `reflect-metadata`, and `rxjs` as
required peers — a new runtime dependency set requiring this ADR per `orbital/CLAUDE.md`'s hard
rule ("Any new dependency needs a `docs/decisions/` entry naming the rejected alternative"), which
`docs/decisions/0003-kubernetes-client.md` already established has no "user already chose it"
exception.

## Decision

Add `@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `@nestjs/serve-static`,
`reflect-metadata`, `rxjs` as runtime dependencies of `packages/server` only (no other package in
this repo depends on NestJS). Use the Express HTTP adapter (`@nestjs/platform-express`), NestJS's
own default: Nest's `@Sse()` decorator (used for `GET /events`, P4.3) is transport-agnostic and
works identically on Express, so there is no concrete SSE-ergonomics reason to prefer the Fastify
adapter. `packages/server` builds via `tsc` (not this repo's usual `tsup`), since NestJS's
decorator-based DI requires `experimentalDecorators`/`emitDecoratorMetadata`, a standard `tsc`
feature; avoiding `tsup` sidesteps an unproven ESM+decorator-metadata bundler interaction.

Exact version pins verified via `npm view <pkg> dist-tags.latest` on 2026-09-09 (same
verification pattern as ADR 0003): `@nestjs/core@12.0.1`, `@nestjs/common@12.0.1`,
`@nestjs/platform-express@12.0.1`, `@nestjs/serve-static@12.0.0`, `@nestjs/testing@12.0.1`
(dev-only), `reflect-metadata@0.2.2`, `rxjs@7.8.2`, `@types/express@5.0.6` (dev-only),
`supertest@7.2.2` (dev-only). These are newer majors than the plan document's illustrative
`^11.0.0` example pins; the plan's own text ("Exact version pins verified via `npm view
@nestjs/core dist-tags` at BUILD time") instructs verifying at BUILD time rather than freezing
the plan's example numbers, so the actually-published latest majors are used.

## Rejected alternatives

- **Node's built-in `http` module**: zero new dependencies, but at 3 routes (2 REST + 1 SSE) with
  JSON responses and per-route error handling, hand-rolled routing/serialization is more
  boilerplate than the user wants to maintain, and this repo has no existing minimal-HTTP-server
  pattern to reuse. Rejected: user's explicit choice was NestJS, and the boilerplate cost is real.
- **Fastify** (standalone, not as a NestJS adapter): lighter footprint, native SSE support via a
  plugin — rejected in favor of the user's explicit NestJS choice; NestJS's own Fastify *adapter*
  remains available later if a concrete performance reason emerges, without a framework rewrite.
- **Express** (standalone, not via NestJS): the most common Node HTTP framework, but has no
  built-in structure (no DI, no module system) — rejected in favor of the user's explicit NestJS
  choice, which uses Express under the hood anyway via `@nestjs/platform-express`.
