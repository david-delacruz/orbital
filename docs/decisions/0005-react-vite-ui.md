# 0005 — React + Vite for packages/ui

Status: accepted, 2026-09-09.

## Context

`plan_v1.md`'s Phase 0 repo layout (line 34) already names "`ui/` React + Vite control room" as
the fixed architecture for `packages/ui`, and `orbital/CLAUDE.md`'s layout table repeats this.
`docs/decisions/0003-kubernetes-client.md` already established that a dependency named directly
in `plan_v1.md` still needs its own ADR — "the rule has no 'already named in plan_v1.md'
exception." `packages/ui` currently contains only a placeholder `README.md`; this is the first
time React/Vite are actually added as dependencies.

## Decision

Add `react`, `react-dom`, `vite`, `@vitejs/plugin-react` as dependencies of `packages/ui` only.
Exact version pins verified via `npm view <pkg> dist-tags.latest` on 2026-09-09 (ADR 0003
precedent): `react@19.3.0`, `react-dom@19.3.0`, `vite@8.2.2`, `@vitejs/plugin-react@6.1.1`,
`@types/react@19.2.18` (dev-only), `@types/react-dom@19.2.7` (dev-only), `jsdom@30.0.1`
(dev-only, for future component tests). These are newer majors than the plan document's
illustrative example pins; the plan's own text instructs verifying exact pins at BUILD time
rather than freezing the plan's example numbers.

## Rejected alternatives

- **Vue**: not chosen; `plan_v1.md` and `orbital/CLAUDE.md` both already fix React as the v1 UI
  framework, and no phase has surfaced a reason to revisit it.
- **Svelte**: smaller bundle size, but a less common choice for a small internal control-room UI
  with no existing team convention favoring it — rejected in favor of `plan_v1.md`'s fixed choice.
- **Create React App (CRA)**: deprecated by its own maintainers and slower dev-server iteration
  than Vite — rejected; Vite is `plan_v1.md`'s own already-fixed bundler choice.

## Consequences

Adding `packages/ui`'s `react@19.3.0` dependency caused pnpm's resolver to re-resolve
`@ai-craft/agent-llm@0.1.1`'s and `@ai-craft/agent-probe@1.0.0`'s optional peer dependency on
`react` from `19.2.8` to `19.3.0` in `pnpm-lock.yaml` (both packages declare `react` as an
optional peer, consumed transitively by `packages/core`, `packages/orbit-workloads`,
`packages/orchestrator`, and `evals`). This is a transitive resolution shift, not a direct
version bump of either vendored package, and is safe: `packages/core` (201/201), `packages/
orchestrator` (35/35), and `packages/orbit-workloads` (85/85) all still pass their full test
suites at the new resolved version (`pnpm test` at the repo root, exit 0, 343/343 total). No
pin/override was added — the resolution is left to follow pnpm's normal peer-dependency
deduplication.
