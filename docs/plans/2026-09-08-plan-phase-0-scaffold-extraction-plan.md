# Phase 0 — Scaffold and Extractions — Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task. Most tasks are file ports (copy +
> header + import rewrite + run the ported spec), not TDD-from-scratch — treat "port, run spec,
> fix import, commit" as the RED→GREEN cycle for these tasks. Genuinely new code
> (`model-router.ts`, `run-observer.ts`, denylist test) follows real TDD (failing test first).
> **Design:** `docs/plans/2026-09-08-plan-phase-0-scaffold-extraction-design.md` (authoritative —
> do not re-derive resolved ambiguities from it).
> **Intent contract:** `plan_v1.md` Phase 0 section + "Decisions fixed for v1" (settled, not
> reopened here).

**Goal:** Stand up the Orbital pnpm workspace and a real, tested `packages/core` containing the
`agent-loop` trust/gate/compact extraction, the `shield` audit-log/policy extraction, and thin
composition wrappers over `@ai-craft/agent-llm` and `@ai-craft/agent-observer`, with CI and the
decision record — nothing from Phase 1 onward.

**Architecture:** A pnpm workspace with one real package (`packages/core`) and four README-only
stub packages. `packages/core` has zero internal sub-packages — extractions live as flat
TypeScript modules under `src/`, each carrying a `// Ported from {repo}@{commit}:{path}` header.
Two new composition files (`model-router.ts`, `run-observer.ts`) wrap the two allowed npm
dependencies; a third extracted file (`prometheus-sink.ts`, newly identified — see Plan-vs-Code
Gaps) supplies the Prometheus sink the published `@ai-craft/agent-observer@0.1.0` does not ship.

**Tech Stack:** TypeScript (strict), Node 22, pnpm workspaces (pnpm 10.22.0 verified locally),
vitest, tsup, ESLint flat config. No Nx, no Turborepo.

**Prerequisites:** None outside this repo. `../ai-craft` (commit `991d840a`) and `../shield`
(commit `5186f766`) are read from, never written to. `@ai-craft/agent-llm@0.1.1` and
`@ai-craft/agent-observer@0.1.0` are public and unauthenticated on the npm registry — no
`NPM_TOKEN` needed anywhere in this phase.

**Durable Decisions (apply to every later phase, not just Phase 0):**
- `packages/core` runtime deps are exactly `@ai-craft/agent-llm` (pinned `0.1.1`),
  `@ai-craft/agent-observer` (pinned `0.1.0`), `json-canonicalize` (`^2.0.0`). No `zod` until
  Phase 1. No `@ai-craft/tokentracker`, `tslib`, or `@ai-craft/evals` ever in `packages/core`.
- Every file ported from `ai-craft` or `shield` carries `// Ported from {repo}@{commit}:{path}`
  and is owned from that point on — Orbital never imports the source packages.
  `packages/orbit-workloads`, `orchestrator`, `server`, `ui` are README-only stubs; no
  `package.json` for them yet (they join the pnpm workspace glob only once Phase 2+ adds one).
- TypeScript `moduleResolution: "bundler"` (see Recommended Defaults) is the project-wide
  resolution strategy — later phases follow it, not `NodeNext`.
- Sibling repos (`../ai-craft`, `../shield`, `../pulse`) are read-only extraction sources for the
  whole `plan_v1.md` lifetime, not just Phase 0.
- **[AMENDMENT, approved at BUILD sign-off]** `createModelRouter`'s `fallback: 'byo' | 'fail'`
  (default `'fail'`) is a durable contract, not a Phase-0-only detail — cluster data must never
  leave the local model without an explicit operator opt-in, in this or any later phase that calls
  the router. `plan_v1.md`'s "Decisions fixed for v1" model-routing line was updated to match.
- **[AMENDMENT, approved at BUILD sign-off]** `packages/core/src/prometheus-sink.ts` is a
  documented-temporary extraction, not a permanent one — Phase 1 must re-pin
  `@ai-craft/agent-observer` to `0.2.0` (once `ai-craft` publishes it, a separate task in that
  repo) and delete this file, importing `PrometheusExporter` from the package directly instead.

---

## Human Layer

### Executive Summary
Phase 0 is a bounded scaffold: create the pnpm workspace, port ~21 already-tested files from two
sibling repos into `packages/core` with corrected import graphs, add two small new composition
wrappers, add a CI workflow, and write the required decision/progress docs. Every extraction
source, commit hash, and published npm version named in the task was independently re-verified
this session by reading the actual files (not trusted from the fit-audit doc alone) — the fit-audit
doc's dependency-graph claims for `agent-loop` and `agent-observer` were sometimes wrong (see
Plan-vs-Code Gaps), and this plan corrects them.

### What I Verified vs What Still Needs Confirmation
- **Confident because:** every extraction file's exact path, import statements, and dependency
  graph were read directly from `../ai-craft` (commit `991d840ae5fc06bd9ab7295e74169176751d1713`)
  and `../shield` (commit `5186f7666df26fb4437b401290150366676e3019`) this session; both commits
  match the task's stated values exactly. `@ai-craft/agent-llm@0.1.1` and
  `@ai-craft/agent-observer@0.1.0` were downloaded from the public npm registry
  (`npm pack`) and their actual shipped `src/index.ts` export lists were read directly —
  `AuthMode`, `Usage`, `Message`, `ContentBlock`, `ToolSpec`, `LLMClient`, `lookupProfile`,
  `EventBus`, `RunSession`, `Sink`, `AgentRunEvent` all exist in the pinned published API. The
  absence of a `PrometheusExporter` export in the published `0.1.0` tarball was independently
  reconfirmed a second time during this plan revision (fresh `npm view`/`npm pack`/full-tarball
  `grep`), and Task P0.4 now also carries its own BUILD-time re-verification gate (step 0) as a
  safety net, since a fresh reviewer pass without network access could not independently confirm
  this scope-driving, planning-session-only claim.
  `pnpm --version` (10.22.0), `node --version` (v22.22.0), and `gh auth status` (both
  `david-gracia` and `volkz` accounts authenticated) were confirmed on this machine. The
  `orbital` directory is confirmed to have **no git repository yet** (`git status` →
  "fatal: not a git repository") — Task 0 below handles this.
- **Still needs confirmation:** the Recommended Defaults below (Prometheus-sink extraction,
  `moduleResolution: "bundler"`, exact devDependency versions) are technical defaults applied
  because they are low-risk and match established project patterns — not literal instructions in
  the task. They are flagged `[CHECKPOINT]` in the Phase Plan for visibility, not because BUILD
  should block on them.
- **Key risks:** the ported `context-gate.ts` inlines two numeric constants instead of importing
  them (drift risk if `@ai-craft/tokentracker` ever changes those values — accepted, per fixed
  decision); `jsonl-store.ts` registers process-level `exit`/`SIGINT`/`SIGTERM` handlers, which is
  pre-existing tested behavior, not a new risk introduced by porting.

### Request Summary
Produce (not execute) a Phase-0-only execution plan for scaffolding the Orbital pnpm workspace and
`packages/core`'s extractions, composition wrappers, CI, and decision docs, per `plan_v1.md` and
the already-resolved design file.

### Requirements Snapshot
- pnpm workspace: Node 22, TypeScript strict, vitest, tsup, ESLint. `packages/core` real;
  `orbit-workloads`/`orchestrator`/`server`/`ui` are README-only stubs.
- `packages/core` extractions: `ToolRegistry`/`TrustedToolRegistry` (+trust), `BudgetGate`,
  `ContextGate` (constants inlined), `compactMessages` (+`compressOutput` transitive dep),
  `shield`'s `audit-log` (evidence/hash/jsonl-store/logger/types), `evaluator` +
  `decision-block` + `policy-schema` (colocated, internal references, `tslib` stripped).
- New composition: `createModelRouter({ local, byo })` (local OpenAI-compatible client, byo
  Anthropic/OpenAI client, local-failure fallback to byo, fallback reported) and
  `createRunObserver()` (wraps `EventBus`/`RunSession`, Prometheus sink attached).
- A denylist contract test enumerating an empty `ToolRegistry` against
  `create, update, patch, delete, exec, attach, portforward, escalate, bind, impersonate`.
- CI: typecheck, lint, test, `pnpm audit`.
- `docs/decisions/0001-runtime-and-reuse.md`, repo-root `progress.md` (newest entry on top,
  verified commands + results — confirmed via `shield`'s own repo-root file, this is the correct
  interpretation, not craftflow's `.craftflow/state/`), repo-root `session-handoff.md` (one
  screen, overwritten each session, per `shield`'s convention) flagging the future `volkz`
  private-GitHub-repo action item as explicitly out of scope for Phase 0.

### Constraints Snapshot
- TypeScript, Node 22, pnpm workspaces, vitest, tsup, no Nx (fixed, not reopened).
- `packages/core` runtime deps exactly `@ai-craft/agent-llm`, `@ai-craft/agent-observer`,
  `json-canonicalize` (no zod, no tokentracker, no evals, no tslib).
- Tools in-process, not MCP (irrelevant to Phase 0's actual file set, but the composition
  wrappers must not introduce an MCP dependency).
- `../ai-craft`, `../shield`, `../pulse` are never edited, never referenced via
  `workspace:`/`file:`, their install/build scripts are never run.
- `@ai-craft/evals` omitted entirely from Phase 0 (404 on npm; recommended default already
  applied per task context, recorded in the ADR as an open item before Phase 2).
- No GitHub repo creation (private, `volkz` account) during Phase 0 — flagged in
  `session-handoff.md` only.

### In Scope
- Workspace scaffold, `packages/core` with all extractions + composition wrappers, denylist
  test, CI workflow, the three doc deliverables, local `git init` + commit history for this work.

### Out Of Scope
- Phases 1–5 of `plan_v1.md` (verdict/evidence schemas, workloads orbit, orchestrator, server/UI,
  Helm, hardening).
- Any change inside `../ai-craft`, `../shield`, `../pulse`.
- Publishing anything to any npm registry.
- Creating the private GitHub repo under `volkz`.
- Adding `@ai-craft/evals` in any form (dependency, vendor, git/file dep).

### Planning Mode
- Plan mode: `execution_plan`
- Verification rigor: `standard` (no security/money/state-machine/irreversible-migration logic is
  implemented in Phase 0 itself — the extracted code that *will* feed a read-only-enforcement
  system is exercised only via its own already-existing upstream specs here, not designed here)

### Open Decisions
- None. (See Recommended Defaults for two low-risk technical defaults applied without a blocking
  question — both have an in-repo-convention-following resolution and are flagged
  `[CHECKPOINT]` for visibility, not for blocking.)

### Differences From Agreement
- The task's enumerated "Verified extraction sources" list did not include a Prometheus sink,
  because the fit-audit doc's claim that `@ai-craft/agent-observer` ships "sinks for Prometheus,
  OTel, HTTP, alerts, archive" describes the **local, unpublished `ai-craft` tree at version
  `0.2.0`**, not the **published, pinned `0.1.0`** version Orbital actually depends on. The
  published `0.1.0` package's `src/index.ts` exports only `TokentrackerSink`, `ConsoleSink`,
  `HttpSink`, `AlertSink`, `DebuggerSink` — no `PrometheusExporter`. This was independently
  reconfirmed a second time during this plan revision (fresh `npm view` + `npm pack` +
  full-tarball `grep -rin "prometheus"` returning zero matches, plus a full re-read of the
  extracted `src/index.ts` export list) — see Codebase Reality Check. Since deliverable #2
  explicitly requires "`createRunObserver()` ... with a `PrometheusExporter` sink," this plan adds
  a fourth extraction (`ai-craft/packages/agent-observer/src/sinks/prometheus.ts` +
  `prometheus.spec.ts`, same commit `991d840a`, zero new runtime deps — it only uses `node:http`/
  `node:net` builtins plus the already-published `Sink`/`AgentRunEvent` types) to satisfy the
  literal deliverable without depending on an unpublished version. Because this scope-driving
  claim was originally asserted from a single planning-session check that a fresh review pass
  could not independently re-verify (no network/npm access in that reviewer's sandbox), Task P0.4
  now also carries an explicit BUILD-time re-verification gate (step 0) that re-checks the
  published package before the extraction proceeds, rather than treating the planning-time finding
  as a permanent guarantee. See Task P0.4 step 0 and the Plan-vs-Code Gaps table.
- `plan_v1.md`'s "`progress.md` ... kept as in `shield`" is interpreted as a literal repo-root
  file (confirmed by inspecting `../shield/progress.md` and `../shield/session-handoff.md`,
  which are real root-level files, distinct from `.craftflow/state/`), not a craftflow-managed
  memory file. Both are created as real deliverables in Task 8, not deferred to router
  memory-finalize.

### Recommended Defaults
- **Prometheus sink gap** → extract `prometheus.ts`/`prometheus.spec.ts` from the local
  `ai-craft` tree (commit `991d840a`) into `packages/core/src/prometheus-sink.ts`, rewriting its
  two imports from relative `ai-craft`-internal paths (`../core/event-bus.js`,
  `../core/types.js`) to the published package's public exports
  (`import type { Sink, AgentRunEvent } from '@ai-craft/agent-observer';`). Zero new
  dependencies; follows the exact "extract with header provenance" pattern already established
  for every other file in this phase. `[CHECKPOINT]` in Task 6.
- **`moduleResolution: "bundler"`** for `packages/core/tsconfig.json` (paired with
  `module: "ESNext"`, `resolveJsonModule: true`) instead of `NodeNext`. Rationale: the ported
  `shield` spec files (`audit-log/index.spec.ts`, `evaluator/index.spec.ts`,
  `decision-block/index.spec.ts`) use extensionless relative imports (`./types`, `./index`),
  while the ported `ai-craft` files use `.js`-suffixed relative imports (`./registry.js`). Under
  `NodeNext` the extensionless ones fail `tsc --noEmit`; `bundler` resolution accepts both styles
  without touching every ported import line, and is what `tsup`/`vitest` (both esbuild-based)
  already assume. This does not reopen "TypeScript strict" — it is an unspecified sub-setting of
  it. `[CHECKPOINT]` in Task 1.
- **devDependency versions** (`typescript`, `vitest`, `tsup`, `eslint`,
  `@typescript-eslint/{parser,eslint-plugin}`) are added via `pnpm add -D -w <pkg>` at BUILD
  time and pinned to whatever the lockfile resolves, rather than this plan guessing exact
  version numbers it cannot verify from a read-only planning pass. Record the resolved versions
  in `progress.md`'s Task 1 entry.

---

## Execution Contract Layer

### Codebase Reality Check
- **Verified files / surfaces:**
  `../ai-craft/packages/agent-loop/src/tools/{registry,trust,compress}.ts(+.spec.ts)`,
  `../ai-craft/packages/agent-loop/src/{budget,context-gate,compact}.ts(+.spec.ts)`,
  `../ai-craft/packages/agent-observer/src/sinks/prometheus.ts(+.spec.ts)`,
  `../shield/packages/audit-log/src/{types,hash,jsonl-store,logger,evidence,index}.ts(+index.spec.ts)`,
  `../shield/packages/{evaluator,policy-schema,decision-block}/src/index.ts(+specs where present)`
  — all read directly this session. `../ai-craft` git HEAD `991d840ae5fc06bd9ab7295e74169176751d1713`,
  `../shield` git HEAD `5186f7666df26fb4437b401290150366676e3019` — both match the task's stated
  values exactly (verified via `git rev-parse HEAD`). Orbital repo root has no `.git` yet
  (verified via `git status`).
- **Existing patterns / constraints:** `../shield` keeps a literal repo-root `progress.md` +
  `session-handoff.md` (not craftflow-managed) — confirmed by reading both files directly.
  `@ai-craft/agent-llm@0.1.1` and `@ai-craft/agent-observer@0.1.0` are public, unauthenticated npm
  packages (confirmed via `npm view` + `npm pack`, no scoped-registry `.npmrc` needed).
- **Pressure points / contradictions:** the fit-audit doc (`docs/fit-audit-ai-craft-shield-pulse.md`)
  describes `agent-observer`'s sink set using the local, ahead-of-npm `0.2.0` tree, which
  overstates what the pinned `0.1.0` dependency actually ships (see Differences From Agreement).
  `shield`'s three policy packages (`evaluator`, `decision-block`, `policy-schema`) each declare
  `tslib` in `package.json` but **no file in any of the three actually imports it** (confirmed via
  `grep -rn "tslib"` across all four `src/` extraction directories — zero matches) — stripping it
  is a no-op, not a risk.

### Living Spec Reconciliation
- None. No `living-spec` key is declared under any `## Doc Targets` overlay in this project's
  `CLAUDE.md`.

### Plan-vs-Code Gaps
| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| `@ai-craft/agent-observer@0.1.0` (published, pinned) exports no Prometheus sink; only the local unpublished `0.2.0` tree has one (reconfirmed twice this planning session via independent `npm pack` + tarball inspection) | Deliverable #2 requires `createRunObserver()` to attach a `PrometheusExporter` sink | Literal deliverable cannot be met by depending on the pinned package alone; this is a scope-driving claim that a fresh review pass without network access could not independently verify | Extract `prometheus.ts`/`prometheus.spec.ts` (Task P0.4), rewritten to import `Sink`/`AgentRunEvent` from the published `@ai-craft/agent-observer` public API instead of `ai-craft`-internal relative paths; Task P0.4 step 0 adds a mandatory BUILD-time re-verification gate before the extraction proceeds, rather than trusting the planning-session finding alone |
| `context-gate.ts` imports `CONTEXT_WARN_THRESHOLD`/`CONTEXT_CRITICAL_THRESHOLD` from `@ai-craft/tokentracker`, not in Orbital's allowed dep list | Inline the two numeric constants (`0.70`, `0.90`) directly in the ported file | Silent value drift if `ai-craft` changes these later | Header comment records the source values and commit; accepted per already-fixed resolution in the design file, not reopened |
| `shield`'s `evaluator`/`decision-block` declare `@shieldhq/*` package-name imports across each other | Colocate all three shield extractions under one directory (`packages/core/src/policy/`) | Import statements referencing `@shieldhq/decision-block` will not resolve in Orbital | Rewrite to relative `./decision-block.js` at port time (Task 4) |
| Orbital repo has no `.git` yet | Plan assumes "frequent commits" per task step | No commit history exists to commit into | Task 0 runs `git init` + first commit before any scaffold work |
| `orbital`'s `pnpm-workspace.yaml` glob (`packages/*`) will include any folder under `packages/` that has a `package.json` | Stub packages (`orbit-workloads`, `orchestrator`, `server`, `ui`) get README-only per the task | If a stub folder accidentally gets a `package.json`, pnpm will try to install/lint/test it in later `pnpm -r` runs before it has real content | Task 1 creates stub folders with `README.md` only, no `package.json` — verified by `ls packages/*/package.json` returning only `packages/core/package.json` |

### Assumption Ledger
- **Proven by code:** all extraction source paths, import graphs, commit hashes, published npm
  versions and their export surfaces (including the absence of a `PrometheusExporter` export in
  `@ai-craft/agent-observer@0.1.0`'s published tarball — independently reconfirmed twice this
  session via separate `npm pack`/tarball-inspection passes; also gated a third time at BUILD
  time via Task P0.4 step 0, since this is a scope-driving claim a fresh review pass without
  network access could not itself verify), absence of `tslib` usage, absence of `.git` in the
  orbital repo, `gh auth status` for both accounts, local `node`/`pnpm` versions,
  `context-gate.spec.ts`'s own separate top-level import of `@ai-craft/tokentracker` (distinct
  from `context-gate.ts`'s import), `ToolRegistry`'s enumeration method (`toSpecs(): ToolSpec[]`,
  confirmed by reading `registry.ts` directly).
- **Inferred:** exact devDependency version numbers for `typescript`/`vitest`/`tsup`/`eslint`
  (resolved at `pnpm add` time, not guessed here); ESLint flat-config rule set is a reasonable
  default (`typescript-eslint` recommended, no opinionated stylistic rules that would fight
  ported code) rather than a literally-specified convention.
- **Needs user confirmation:** none blocking. The two `[CHECKPOINT]`-flagged Recommended
  Defaults (Prometheus extraction, `moduleResolution: "bundler"`) are low-risk, in-pattern, and
  proceed without blocking BUILD, per the same "recommended default, flagged for override" shape
  already established for the `@ai-craft/evals` 404 decision.

### Fresh Review Resolution
- **Accepted findings (pass 1 of 2, `plan-gap-reviewer`):**
  - *repo_mismatches (blocking):* `context-gate.spec.ts` has its own separate top-level import of
    `CONTEXT_WARN_THRESHOLD`/`CONTEXT_CRITICAL_THRESHOLD` from `@ai-craft/tokentracker` (line 3,
    used at lines 46/54), distinct from `context-gate.ts`'s own import — independently
    reconfirmed by re-reading `../ai-craft/packages/agent-loop/src/context-gate.spec.ts` and
    `context-gate.ts` directly this revision. Fixed: P0.2 step 14 now exports the two inlined
    constants from `context-gate.ts`; P0.2 step 15 now rewrites the spec's import to pull them
    from `./context-gate.js` instead of `@ai-craft/tokentracker`; P0.2's Required checks/Exit
    criteria updated to explicitly cover both import sites.
  - *open_decisions_presented_as_settled (blocking):* the claim that published
    `@ai-craft/agent-observer@0.1.0` lacks `PrometheusExporter` was carried forward as settled
    fact from a single planning-session `npm pack` check the reviewer's sandbox could not
    independently verify. Fixed: independently reconfirmed a second time this revision (fresh
    `npm view`/`npm pack`/tarball extraction/`grep -rin "prometheus"` across the full package,
    zero matches; full re-read of `src/index.ts`'s export list); Task P0.4 now adds an explicit
    BUILD-time re-verification gate (step 0) that re-checks the published package before the
    4th extraction proceeds, so the decision is gated at BUILD time rather than resting solely on
    the planning-time assertion. Differences From Agreement, the Executive Summary/Verified
    section, the Plan-vs-Code Gaps table, and the Assumption Ledger all updated to reflect the
    gate rather than presenting the claim as unconditionally settled.
  - *ADVISORY — P0.5 method name:* `ToolRegistry`'s enumeration method is `toSpecs(): ToolSpec[]`,
    not `list()`/`getAll()` — confirmed directly against `registry.ts` line 32. Fixed: P0.5 step 1
    and the Key Assumptions section now use `registry.toSpecs().map(s => s.name)`.
  - *ADVISORY — P0.8 spec-file count:* corrected "25 spec files... sums to 17" to 13, matching
    this plan's own enumerated file lists (6 + 3 + 3 + 1). Fixed: P0.8 step 1 rewritten with the
    explicit per-phase breakdown.
- **Rejected findings:** None — both blocking findings and both advisory findings were valid and
  were accepted as described above.

### Current State
- Orbital repo: `CLAUDE.md`, `plan_v1.md`, `docs/fit-audit-ai-craft-shield-pulse.md`,
  `docs/plans/2026-09-08-plan-phase-0-scaffold-extraction-design.md` exist. No `.git`, no
  `package.json`, no `packages/`, no `docs/decisions/`, no `.github/`. Nothing to migrate away
  from — this is a from-empty scaffold.

### Alternatives
- Not applicable — `execution_plan` mode. The one place a real alternative existed (how to get a
  Prometheus sink without an unpublished dependency) is resolved under Recommended Defaults, not
  left as an open architectural choice: the only two live options were "extract, header-provenance,
  zero new deps" (chosen) vs. "add `prom-client` as a new runtime dependency" (rejected — violates
  the fixed exact-three-deps constraint and would need its own `docs/decisions/` entry naming a
  rejected alternative for no real benefit over the already-available extraction path).

### Drawbacks
- Not applicable — `execution_plan` mode, no RFC-level tradeoff being decided.

### Critical-Path Verification Design
- Behavior contract: Not required (`verification_rigor: standard`).
- Edge-case catalog: Not required; ported specs already cover their own edge cases upstream
  (hash-chain tamper detection, budget/context threshold boundaries, decision-block parsing
  malformed input, denylist enumeration).
- Provable properties: None required for Phase 0.
- Purity boundary map: Not required.
- Verification strategy: run every ported `.spec.ts` unmodified under Orbital's own vitest;
  write new tests for the two new composition files and the denylist contract test; `pnpm audit`
  as the dependency-hygiene gate; five exit-gate commands (below) as the phase-closing proof.

### Phase Dependency Map
- **P0.0** (git init + workspace root files): no dependencies, creates the repo's git history and
  root config, enables every later task.
- **P0.1** (workspace scaffold: pnpm-workspace.yaml, root package.json/tsconfig/eslint,
  `packages/core` skeleton, stub packages): depends on P0.0, creates the installable workspace,
  enables P0.2–P0.6.
- **P0.2** (extract `agent-loop` tools/gates) and **P0.3** (extract `shield` audit-log + policy):
  both depend on P0.1 only, touch disjoint file sets, run in parallel.
- **P0.4** (composition: `model-router.ts`, `run-observer.ts`, `prometheus-sink.ts`): depends on
  P0.1 (package.json deps installed) and conceptually on P0.2's `ToolSpec`/`Message` types being
  available from `@ai-craft/agent-llm` (already a package dep, not a file dep) — no file
  dependency on P0.2/P0.3's output, can start once P0.1 is done.
- **P0.5** (denylist contract test): depends on P0.2 (needs `ToolRegistry` ported).
- **P0.6** (CI workflow): depends on P0.1–P0.5 producing a working `pnpm install && pnpm
  typecheck && pnpm lint && pnpm test` locally, since CI just replays that.
- **P0.7** (decision doc + progress.md + session-handoff.md): depends on all prior tasks'
  outcomes being known (what was ported, what defaults were applied, what's deferred), can be
  drafted in parallel with P0.6 and finalized last.
- **P0.8** (exit gate verification): depends on everything; final phase-closing task.

### Phase Plan

- **P0.0 — Git init and root housekeeping** (strategy: mvp_first): objective: give the repo a git
  history before any scaffold work lands. Files: `.gitignore` (new), no other surfaces.
  Dependencies: none. Allowed scope: git init + first commit of existing untracked files
  (`CLAUDE.md`, `plan_v1.md`, `docs/`). Out-of-scope drift: do not touch `../ai-craft`/`../shield`/
  `../pulse` git state. Expected artifacts: `.git/`, `.gitignore`. Required checks: `git log
  --oneline` shows one commit. Checkpoint type: none (AFK). Exit criteria: `git status` reports a
  clean tree with the existing docs tracked.
  - Write `.gitignore`: `node_modules/`, `dist/`, `*.tsbuildinfo`, `coverage/`, `.DS_Store`,
    `.env`, `.env.local`.
  - Run: `cd /Users/david.gracia/Desktop/projects/own/orbital && git init`
  - Run: `git add CLAUDE.md plan_v1.md docs/ .gitignore && git commit -m "chore: initial commit (CLAUDE.md, plan_v1.md, docs)"`
  - Run: `git log --oneline` — Expected: one commit listed.

- **P0.1 — Workspace scaffold** (strategy: incremental): objective: an installable pnpm workspace
  with `packages/core`'s skeleton and four README-only stubs. Files: `pnpm-workspace.yaml`,
  `package.json` (root), `.nvmrc`, `tsconfig.base.json`, `eslint.config.js` (root),
  `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/tsup.config.ts`,
  `packages/core/vitest.config.ts`, `packages/{orbit-workloads,orchestrator,server,ui}/README.md`.
  Dependencies: P0.0. Allowed scope: workspace/tooling config only, no extraction content yet.
  Out-of-scope drift: do not add `package.json` to any stub package. Expected artifacts: `pnpm
  install` succeeds with one real workspace package. Required checks: `pnpm install`, `ls
  packages/*/package.json` shows exactly `packages/core/package.json`. Checkpoint type: none
  (AFK), except the `[CHECKPOINT]` note below (informational, not blocking). Exit criteria: `pnpm
  install` exits 0; `pnpm -F @orbital/core exec tsc --noEmit` runs (even with an empty `src/`)
  without a config error.
  1. Write `.nvmrc` with content `22`.
  2. Write root `package.json`:
     ```json
     {
       "name": "orbital",
       "private": true,
       "version": "0.0.0",
       "packageManager": "pnpm@10.22.0",
       "engines": { "node": ">=22.0.0" },
       "scripts": {
         "typecheck": "pnpm -r run typecheck",
         "lint": "pnpm -r run lint",
         "test": "pnpm -r run test",
         "audit": "pnpm audit --audit-level=high"
       }
     }
     ```
  3. Write `pnpm-workspace.yaml`:
     ```yaml
     packages:
       - 'packages/*'
     ```
  4. Write `tsconfig.base.json` (root) — **`[CHECKPOINT]` (Recommended Default, see above):**
     ```json
     {
       "compilerOptions": {
         "target": "ES2022",
         "module": "ESNext",
         "moduleResolution": "bundler",
         "resolveJsonModule": true,
         "esModuleInterop": true,
         "strict": true,
         "skipLibCheck": true,
         "forceConsistentCasingInFileNames": true,
         "declaration": true,
         "isolatedModules": true
       }
     }
     ```
  5. Write root `eslint.config.js` using `typescript-eslint`'s recommended flat config, applied
     to `packages/*/src/**/*.ts`, ignoring `dist/` and `**/*.spec.ts` from the `no-unused-vars`
     rule where a spec intentionally imports test-only helpers.
  6. Write `packages/core/package.json`:
     ```json
     {
       "name": "@orbital/core",
       "version": "0.1.0",
       "private": true,
       "type": "module",
       "main": "./dist/index.js",
       "types": "./dist/index.d.ts",
       "engines": { "node": ">=22.0.0" },
       "scripts": {
         "build": "tsup",
         "typecheck": "tsc --noEmit",
         "lint": "eslint src",
         "test": "vitest run"
       },
       "dependencies": {
         "@ai-craft/agent-llm": "0.1.1",
         "@ai-craft/agent-observer": "0.1.0",
         "json-canonicalize": "^2.0.0"
       },
       "devDependencies": {}
     }
     ```
     Then run `pnpm add -D -w typescript vitest tsup eslint typescript-eslint` (root, shared
     devDependencies) and record the resolved versions in `progress.md`'s Task 1 entry.
  7. Write `packages/core/tsconfig.json` extending `../../tsconfig.base.json`, `rootDir: "src"`,
     `outDir: "dist"`, `include: ["src"]`.
  8. Write `packages/core/tsup.config.ts`: entry `src/index.ts`, format `esm`, `dts: true`,
     `clean: true`.
  9. Write `packages/core/vitest.config.ts`: `test.include: ['src/**/*.spec.ts']`,
     `test.environment: 'node'`.
  10. Create `packages/core/src/index.ts` as an empty barrel (will be filled in P0.2–P0.4):
      `export {};`
  11. Create four stub packages, each with only a `README.md` (one sentence: "Stub for Phase N —
      see `plan_v1.md`."): `packages/orbit-workloads/README.md` (Phase 2),
      `packages/orchestrator/README.md` (Phase 3), `packages/server/README.md` (Phase 4),
      `packages/ui/README.md` (Phase 4).
  12. Run: `pnpm install` — Expected: exits 0, lockfile created.
  13. Run: `ls packages/*/package.json` — Expected: only `packages/core/package.json` listed.
  14. Commit: `git add -A && git commit -m "chore: pnpm workspace scaffold, packages/core skeleton, README stubs"`

- **P0.2 — Extract agent-loop tools and gates** [P with P0.3] (strategy: incremental): objective:
  port `ToolRegistry`/`TrustedToolRegistry`/`BudgetGate`/`ContextGate`/`compactMessages`/
  `compressOutput` with all their original specs passing. Files: create
  `packages/core/src/tools/{registry,registry.spec,trust,trust.spec,compress,compress.spec}.ts`,
  `packages/core/src/{budget,budget.spec,context-gate,context-gate.spec,compact,compact.spec}.ts`.
  Dependencies: P0.1. Allowed scope: these 12 files only, plus the `src/index.ts` barrel.
  Out-of-scope drift: do not port `loop.ts`, `loop.context-gate.spec.ts`, or anything else under
  `agent-loop/src/`. Expected artifacts: 12 ported files, all specs green. Required checks:
  `pnpm -F @orbital/core test` (scoped to these specs), `pnpm -F @orbital/core exec tsc
  --noEmit`. Checkpoint type: none (AFK). Exit criteria: all 6 spec files pass; no import
  resolves to `@ai-craft/tokentracker` or any `ai-craft`-internal relative path — this applies to
  **both** `context-gate.ts`'s own import (step 14) and `context-gate.spec.ts`'s separate,
  independent import of the same two constants (step 15); `grep -rn "@ai-craft/tokentracker"
  packages/core/src` returning no output is the mechanical check for this.
  1. Copy `../ai-craft/packages/agent-loop/src/tools/registry.ts` →
     `packages/core/src/tools/registry.ts`. Prepend header:
     `// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/tools/registry.ts`
     Import (`import type { ToolSpec } from '@ai-craft/agent-llm';`) is unchanged — same package,
     already correct.
  2. Copy `registry.spec.ts` alongside, same header. Its relative import (`./registry.js` or
     similar) is unchanged since both files stay in the same directory.
  3. Run: `pnpm -F @orbital/core exec vitest run src/tools/registry.spec.ts` — Expected: PASS.
  4. Commit: `git add packages/core/src/tools/registry.ts packages/core/src/tools/registry.spec.ts && git commit -m "feat(core): port ToolRegistry from ai-craft"`
  5. Copy `trust.ts` + `trust.spec.ts` → `packages/core/src/tools/`, same header pattern. Its
     import `import { ToolRegistry } from './registry.js';` is unchanged (same directory).
  6. Run: `pnpm -F @orbital/core exec vitest run src/tools/trust.spec.ts` — Expected: PASS.
  7. Commit: `git add packages/core/src/tools/trust.ts packages/core/src/tools/trust.spec.ts && git commit -m "feat(core): port TrustedToolRegistry from ai-craft"`
  8. Copy `../ai-craft/packages/agent-loop/src/tools/compress.ts` + `compress.spec.ts` →
     `packages/core/src/tools/`, same header pattern (no imports to rewrite — zero dependencies).
  9. Run: `pnpm -F @orbital/core exec vitest run src/tools/compress.spec.ts` — Expected: PASS.
  10. Commit: `git add packages/core/src/tools/compress.ts packages/core/src/tools/compress.spec.ts && git commit -m "feat(core): port compressOutput from ai-craft (compact.ts transitive dep)"`
  11. Copy `../ai-craft/packages/agent-loop/src/budget.ts` + `budget.spec.ts` →
      `packages/core/src/`, same header pattern. Import
      (`import type { AuthMode, Usage } from '@ai-craft/agent-llm'; import { lookupProfile } from '@ai-craft/agent-llm';`)
      is unchanged.
  12. Run: `pnpm -F @orbital/core exec vitest run src/budget.spec.ts` — Expected: PASS.
  13. Commit: `git add packages/core/src/budget.ts packages/core/src/budget.spec.ts && git commit -m "feat(core): port BudgetGate from ai-craft"`
  14. Copy `../ai-craft/packages/agent-loop/src/context-gate.ts` → `packages/core/src/context-gate.ts`.
      Header includes the port line plus:
      `// CONTEXT_WARN_THRESHOLD (0.70) and CONTEXT_CRITICAL_THRESHOLD (0.90) inlined below —`
      `// originally imported from @ai-craft/tokentracker, not an allowed Orbital dependency.`
      `// Exported (not just local) because context-gate.spec.ts also imports these two constants`
      `// directly, separately from this file's own import — see step 15.`
      Replace the import line
      `import { CONTEXT_WARN_THRESHOLD, CONTEXT_CRITICAL_THRESHOLD } from '@ai-craft/tokentracker';`
      with two exported local constants:
      `export const CONTEXT_WARN_THRESHOLD = 0.70;` and
      `export const CONTEXT_CRITICAL_THRESHOLD = 0.90;` immediately below the header. Keep
      `import type { Usage } from '@ai-craft/agent-llm';` unchanged.
  15. Copy `context-gate.spec.ts` (**not** `loop.context-gate.spec.ts`) alongside, same header.
      **This spec file has its own separate top-level import of the banned package, distinct
      from `context-gate.ts`'s own import handled in step 14 above** — verified directly against
      `../ai-craft/packages/agent-loop/src/context-gate.spec.ts` line 3:
      `import { CONTEXT_WARN_THRESHOLD, CONTEXT_CRITICAL_THRESHOLD } from '@ai-craft/tokentracker';`,
      used in assertions at lines 46 and 54 (`expect(gate.percentFull()).toBeCloseTo(CONTEXT_WARN_THRESHOLD, 10)`
      and the `CONTEXT_CRITICAL_THRESHOLD` equivalent). Since `@ai-craft/tokentracker` is never
      installed in Orbital, rewrite this spec's line 3 from
      `import { CONTEXT_WARN_THRESHOLD, CONTEXT_CRITICAL_THRESHOLD } from '@ai-craft/tokentracker';`
      to `import { CONTEXT_WARN_THRESHOLD, CONTEXT_CRITICAL_THRESHOLD } from './context-gate.js';`
      (merge with the existing `import { ContextGate } from './context-gate.js';` line into one
      import statement, or keep as two lines from the same specifier — either is fine), now that
      step 14 exports both constants from `context-gate.ts`. All other imports (`vitest`,
      `type { Usage } from '@ai-craft/agent-llm'`) and all assertion bodies are unchanged.
  16. Run: `pnpm -F @orbital/core exec vitest run src/context-gate.spec.ts` — Expected: PASS.
  17. Commit: `git add packages/core/src/context-gate.ts packages/core/src/context-gate.spec.ts && git commit -m "feat(core): port ContextGate from ai-craft, inline tokentracker thresholds"`
  18. Copy `../ai-craft/packages/agent-loop/src/compact.ts` + `compact.spec.ts` →
      `packages/core/src/`, same header pattern. Imports
      (`import type { Message, ContentBlock } from '@ai-craft/agent-llm'; import { compressOutput } from './tools/compress.js';`)
      are unchanged — `compress.ts` already lives at `packages/core/src/tools/compress.ts`
      (Task 8 above), so the relative path resolves correctly.
  19. Run: `pnpm -F @orbital/core exec vitest run src/compact.spec.ts` — Expected: PASS.
  20. Commit: `git add packages/core/src/compact.ts packages/core/src/compact.spec.ts && git commit -m "feat(core): port compactMessages from ai-craft"`
  21. Run all of P0.2's specs together:
      `pnpm -F @orbital/core exec vitest run src/tools/registry.spec.ts src/tools/trust.spec.ts src/tools/compress.spec.ts src/budget.spec.ts src/context-gate.spec.ts src/compact.spec.ts`
      — Expected: 6 files, all PASS.

- **P0.3 — Extract shield audit-log and policy** [P with P0.2] (strategy: incremental):
  objective: port `audit-log` (evidence/hash/jsonl-store/logger/types/index) and the three policy
  packages (`evaluator`, `decision-block`, `policy-schema`) colocated under one directory, with
  `tslib` stripped and `@shieldhq/*` imports rewritten to relative paths. Files: create
  `packages/core/src/audit-log/{types,hash,jsonl-store,logger,evidence,index}.ts` +
  `index.spec.ts`; `packages/core/src/policy/{decision-block,policy-schema,evaluator}.ts` +
  `shield-schema.json` + specs where they exist. Dependencies: P0.1. Allowed scope: these 13
  files. Out-of-scope drift: do not port `shield/policy-signing`, `shield/hitl`, or
  `shield/compiler`. Expected artifacts: 13 ported files, all specs green, no `tslib` or
  `@shieldhq/*` import remaining anywhere in `packages/core`. Required checks: `pnpm -F
  @orbital/core test` (scoped), `grep -r "@shieldhq\|tslib" packages/core/src` returns nothing.
  Checkpoint type: none (AFK). Exit criteria: all audit-log + policy specs pass; the grep above is
  empty.
  1. Copy `../shield/packages/audit-log/src/types.ts` → `packages/core/src/audit-log/types.ts`,
     header: `// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/audit-log/src/types.ts`.
     No imports to change (none present).
  2. Copy `hash.ts` → same directory, same header pattern. Imports
     (`import * as crypto from 'crypto'; import { canonicalize } from 'json-canonicalize'; import type { AuditEntry } from './types';`)
     unchanged.
  3. Copy `jsonl-store.ts` → same directory, same header pattern. Imports (`fs`, `./types`,
     `./hash`) unchanged.
  4. Copy `logger.ts` → same directory, same header pattern. Import (`./types`) unchanged.
  5. Copy `evidence.ts` → same directory, same header pattern. Import (`./types`) unchanged.
  6. Copy `index.ts` → same directory, same header pattern. Re-export lines
     (`export * from './types'; export * from './hash'; export * from './jsonl-store'; export * from './logger'; export * from './evidence';`)
     unchanged.
  7. Copy `index.spec.ts` → same directory, same header pattern. Its imports (`os`, `path`, `fs`,
     `crypto`, `json-canonicalize`, `./types`, `./hash`, `./jsonl-store`, `./logger`,
     `./evidence`) are unchanged — all relative paths already match Orbital's layout.
  8. Run: `pnpm -F @orbital/core exec vitest run src/audit-log/index.spec.ts` — Expected: PASS.
  9. Commit: `git add packages/core/src/audit-log && git commit -m "feat(core): port audit-log (hash-chained evidence log) from shield"`
  10. Copy `../shield/packages/decision-block/src/index.ts` →
      `packages/core/src/policy/decision-block.ts`, header:
      `// Ported from shield@5186f7666df26fb4437b401290150366676e3019:packages/decision-block/src/index.ts`.
      No imports present in this file — copy verbatim.
  11. Copy `decision-block/src/index.spec.ts` →
      `packages/core/src/policy/decision-block.spec.ts`, same header. Rewrite its import
      `import { parseDecisionBlock, validateDecisionBlock } from './index';` to
      `import { parseDecisionBlock, validateDecisionBlock } from './decision-block';` (filename
      changed from `index` to `decision-block` to disambiguate from the other colocated files'
      specs in the same directory).
  12. Copy `../shield/packages/policy-schema/src/index.ts` →
      `packages/core/src/policy/policy-schema.ts` + `../shield/packages/policy-schema/src/shield-schema.json`
      → `packages/core/src/policy/shield-schema.json`, same header pattern on `policy-schema.ts`.
      Import `import schema from './shield-schema.json';` is unchanged (relative, colocated).
      No spec file exists for this package — do not invent one.
  13. Copy `../shield/packages/evaluator/src/index.ts` → `packages/core/src/policy/evaluator.ts`,
      same header pattern. Rewrite `import type { DecisionBlock } from '@shieldhq/decision-block';`
      to `import type { DecisionBlock } from './decision-block.js';`.
  14. Copy `evaluator/src/index.spec.ts` → `packages/core/src/policy/evaluator.spec.ts`, same
      header. Rewrite its import `import { createEvaluator, PolicyArtifact } from './index';` to
      `import { createEvaluator, PolicyArtifact } from './evaluator';`, and
      `import type { DecisionBlock } from '@shieldhq/decision-block';` to
      `import type { DecisionBlock } from './decision-block.js';`.
  15. Run: `pnpm -F @orbital/core exec vitest run src/policy/decision-block.spec.ts src/policy/evaluator.spec.ts` — Expected: 2 files, PASS.
  16. Run: `grep -rn "@shieldhq\|tslib" packages/core/src` — Expected: no output.
  17. Commit: `git add packages/core/src/policy && git commit -m "feat(core): port evaluator, decision-block, policy-schema from shield, colocated"`

- **P0.4 — Composition: model router, run observer, Prometheus sink** (strategy: incremental):
  objective: wrap `@ai-craft/agent-llm` and `@ai-craft/agent-observer` behind
  `createModelRouter`/`createRunObserver`, extracting the Prometheus sink to close the gap in
  Differences From Agreement. **[AMENDMENT, approved at BUILD sign-off]:** `createModelRouter`
  takes an explicit `fallback: 'byo' | 'fail'` option (default `'fail'`) — on local failure with
  `'fail'` it rejects with a typed error naming the local endpoint instead of silently sending
  cluster data to the BYO model; only `fallback: 'byo'` delegates and reports via `onFallback`.
  `prometheus-sink.ts` is explicitly a **temporary** extraction (see `docs/decisions/0001`): delete
  it in Phase 1 once `ai-craft` publishes `agent-observer@0.2.0` and Orbital re-pins. Files: create
  `packages/core/src/{model-router,model-router.spec,run-observer,run-observer.spec,prometheus-sink,prometheus-sink.spec}.ts`.
  Dependencies: P0.1 (package deps installed); no file dependency on P0.2/P0.3. Allowed scope:
  these 6 new files only. Out-of-scope drift: no Slack/webhook delivery logic (Phase 3), no
  Prometheus scrape-endpoint wiring into a real server (Phase 4) — `run-observer.ts` only
  constructs and returns the wired objects. Expected artifacts: 6 files, 4 spec cases across 3
  spec files green (model-router has 2 cases: `fallback:'fail'` and `fallback:'byo'`).
  Required checks: `pnpm -F @orbital/core test` (scoped), plus the BUILD-time gate in step 0
  below (now including the `AgentRunEvent`/`Sink` type-shape diff — abort on mismatch). Checkpoint
  type: none (AFK), with one informational `[CHECKPOINT]` below. Exit criteria: the BUILD-time gate
  in step 0 (including the type-shape diff) passes; both model-router fallback-mode tests pass;
  Prometheus
  `/metrics` smoke test passes.
  0. **BUILD-time verification gate (do this before step 1, every time this task runs — do not
     treat the planning-session finding as sufficient on its own):** the claim that published
     `@ai-craft/agent-observer@0.1.0` ships no `PrometheusExporter` was independently reconfirmed
     twice during planning (once via `npm pack` + tarball inspection during the original planning
     pass, and a second time during this revision via
     `npm view @ai-craft/agent-observer@0.1.0 dist.tarball` followed by downloading and extracting
     that exact tarball and running `grep -rin "prometheus" package/` across the entire extracted
     package, which returned zero matches, and inspecting `package/src/index.ts`'s full export
     list directly, which contains no `Prometheus*` export). Both planning-time checks agree, but
     a planning-session claim is still not a BUILD-time guarantee (versions can be republished,
     the plan could be executed much later, or a future rebase of this plan could bump the pin).
     Re-run the check at BUILD time before proceeding with the 4th extraction:
     `npm view @ai-craft/agent-observer@0.1.0 dist.tarball`, then download and inspect that
     tarball's `src/index.ts` (or run `npm pack @ai-craft/agent-observer@0.1.0` in a scratch
     directory and `grep -rin "prometheus" package/`). If a `PrometheusExporter` (or equivalent)
     export is now present in the pinned `0.1.0` version, stop and re-open this decision (import it
     directly from the package instead of extracting a duplicate copy — do not proceed with steps
     1–4 below until that is resolved). If the gate confirms no such export exists (expected,
     given both planning-time checks agreeing), proceed to the type-shape check below before
     steps 1–4.

     **[AMENDMENT, approved at BUILD sign-off]:** additionally diff the `AgentRunEvent` and `Sink`
     type shapes between the published `0.1.0` tarball (extracted in the check above, read
     `package/src/core/types.d.ts` and `package/src/core/event-bus.d.ts` or equivalent published
     `.d.ts`/`.ts` sources) and `../ai-craft`'s local tree (`packages/agent-observer/src/core/{types,event-bus}.ts`,
     the same files `prometheus.ts` is being extracted from at commit `991d840a`). Compare field-by-field
     (property names, types, optionality) for both interfaces. If they differ in any way, **abort
     this extraction** — do not proceed with steps 1–4 — because `prometheus-sink.ts`'s rewritten
     import (`import type { AgentRunEvent, Sink } from '@ai-craft/agent-observer';`, step 1 below)
     would then bind the extracted class's logic (written against the local tree's shapes) to
     structurally different published types, which could compile without error yet behave
     incorrectly at runtime. Record the abort and the exact diff in
     `docs/decisions/0001-runtime-and-reuse.md` if this happens, and treat it as a blocking gap
     requiring a fresh decision before continuing Phase 0. If the types match exactly (expected),
     proceed with steps 1–4.
  1. **`[CHECKPOINT]` (Recommended Default, see above):** Copy
     `../ai-craft/packages/agent-observer/src/sinks/prometheus.ts` →
     `packages/core/src/prometheus-sink.ts`, header:
     `// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-observer/src/sinks/prometheus.ts`
     `// Rewritten to import Sink/AgentRunEvent from the published @ai-craft/agent-observer`
     `// package instead of ai-craft-internal relative paths (../core/event-bus.js, ../core/types.js) —`
     `// the published 0.1.0 dependency does not itself ship this sink; see docs/decisions/0001.`
     Rewrite the two import lines from
     `import type { AgentRunEvent } from '../core/types.js'; import type { Sink } from '../core/event-bus.js';`
     to `import type { AgentRunEvent, Sink } from '@ai-craft/agent-observer';`. Class name
     `PrometheusExporter` and all behavior unchanged.
  2. Copy `prometheus.spec.ts` → `packages/core/src/prometheus-sink.spec.ts`, same header.
     Rewrite its imports `import { PrometheusExporter } from './prometheus.js';` and
     `import type { AgentRunEvent } from '../core/types.js';` to
     `import { PrometheusExporter } from './prometheus-sink.js';` and
     `import type { AgentRunEvent } from '@ai-craft/agent-observer';`.
  3. Run: `pnpm -F @orbital/core exec vitest run src/prometheus-sink.spec.ts` — Expected: PASS.
  4. Commit: `git add packages/core/src/prometheus-sink.ts packages/core/src/prometheus-sink.spec.ts && git commit -m "feat(core): extract PrometheusExporter sink (published agent-observer 0.1.0 lacks one)"`
  5. Write the failing test first for `run-observer.ts`
     (`packages/core/src/run-observer.spec.ts`): construct `createRunObserver()`, assert it
     returns `{ bus: EventBus, session: RunSession, prometheus: PrometheusExporter }`; assert
     `bus.publish(...)` reaches the attached `PrometheusExporter` (spy via a second fake `Sink`
     registered on the same bus, or by hitting the exporter's `/metrics` HTTP endpoint after
     publishing a `run_complete` event and asserting the response body contains
     `agent_observer_events_total`).
  6. Run: `pnpm -F @orbital/core exec vitest run src/run-observer.spec.ts` — Expected: FAIL
     (`createRunObserver is not defined`).
  7. Write `packages/core/src/run-observer.ts`: `import { EventBus, RunSession } from '@ai-craft/agent-observer'; import { PrometheusExporter } from './prometheus-sink.js';`
     Export `createRunObserver(opts?: { provider?: string; model?: string | null }): { bus: EventBus; session: RunSession; prometheus: PrometheusExporter }` —
     constructs a `PrometheusExporter`, registers it on a new `EventBus`, constructs a
     `RunSession(bus, opts?.provider ?? 'unknown', opts?.model ?? null)`, returns all three.
  8. Run: `pnpm -F @orbital/core exec vitest run src/run-observer.spec.ts` — Expected: PASS.
  9. Commit: `git add packages/core/src/run-observer.ts packages/core/src/run-observer.spec.ts && git commit -m "feat(core): add createRunObserver wrapping agent-observer + PrometheusExporter"`
  10. **[AMENDMENT, approved at BUILD sign-off — supersedes the original PLAN-stage design]:**
      Write the failing tests first for `model-router.ts` (`packages/core/src/model-router.spec.ts`),
      one spec per `fallback` mode using `createFake` from `@ai-craft/agent-llm` (or a hand-rolled
      object satisfying the `LLMClient` interface) for both `local` and `byo`:
      - `fallback: 'fail'` (default): construct `createModelRouter({ local: fakeLocalThatThrows, byo: fakeByo })` (no `fallback` passed, or `fallback: 'fail'` explicit); assert that when
        `local.chat(...)`/`local.stream(...)` rejects, the router rejects too, with a typed error
        (e.g. `LocalModelUnavailableError`) whose message/fields name the local endpoint (`opts.local`'s
        configured `baseUrl` or equivalent identifier) — assert `byo` is never called in this mode.
      - `fallback: 'byo'`: construct `createModelRouter({ local: fakeLocalThatThrows, byo: fakeByo, fallback: 'byo', onFallback })`; assert that on local rejection the router delegates to `byo`,
        the call succeeds with `byo`'s result, and `onFallback` is called reporting the fallback
        (reason + that cluster data is now going to the BYO model).
      - Both modes: assert that when `local` succeeds, `byo` is never called regardless of `fallback` setting.
  11. Run: `pnpm -F @orbital/core exec vitest run src/model-router.spec.ts` — Expected: FAIL (both new specs).
  12. Write `packages/core/src/model-router.ts`: `import type { LLMClient } from '@ai-craft/agent-llm';`
      Define `export class LocalModelUnavailableError extends Error { constructor(localEndpoint: string, cause: unknown) { super(\`Local model endpoint unavailable: ${localEndpoint}\`); this.cause = cause; } }`
      (or equivalent typed-error shape naming the local endpoint). Export
      `createModelRouter(opts: { local: LLMClient; byo: LLMClient; fallback?: 'byo' | 'fail'; onFallback?: (reason: unknown) => void }): LLMClient` —
      defaults `fallback` to `'fail'`. Returns an `LLMClient`-shaped object whose methods try
      `local` first; on rejection, if `opts.fallback === 'byo'`, call `opts.onFallback?.(error)` then
      delegate to `byo`; otherwise (`fallback: 'fail'`, the default) reject with
      `new LocalModelUnavailableError(<local endpoint identifier>, error)` — cluster data must never
      silently leave the local model without the operator explicitly passing `fallback: 'byo'`.
  13. Run: `pnpm -F @orbital/core exec vitest run src/model-router.spec.ts` — Expected: PASS (both modes).
  14. Commit: `git add packages/core/src/model-router.ts packages/core/src/model-router.spec.ts && git commit -m "feat(core): add createModelRouter with explicit fallback:'byo'|'fail' (default fail)"`
  15. Update `packages/core/src/index.ts` to re-export everything ported/written in P0.2–P0.4
      (`export * from './tools/registry.js'; export * from './tools/trust.js';
      export * from './tools/compress.js'; export * from './budget.js';
      export * from './context-gate.js'; export * from './compact.js';
      export * from './audit-log/index.js'; export * from './policy/decision-block.js';
      export * from './policy/policy-schema.js'; export * from './policy/evaluator.js';
      export * from './prometheus-sink.js'; export * from './run-observer.js';
      export * from './model-router.js';`).
  16. Run: `pnpm -F @orbital/core exec tsc --noEmit` — Expected: exits 0 (no type errors across
      the full barrel).
  17. Commit: `git add packages/core/src/index.ts && git commit -m "feat(core): barrel-export all Phase 0 modules"`

- **P0.5 — Denylist contract test** (strategy: mvp_first): objective: prove an empty
  `ToolRegistry` contains no write-verb tool names, the contract Phase 2's real tools must keep
  passing. Files: create `packages/core/src/tools/registry-denylist.spec.ts`. Dependencies: P0.2
  (`ToolRegistry` ported). Allowed scope: this one file. Out-of-scope drift: do not register any
  real tool handlers yet (that's Phase 2). Expected artifacts: 1 new spec file, passing. Required
  checks: `pnpm -F @orbital/core exec vitest run src/tools/registry-denylist.spec.ts`. Checkpoint
  type: none (AFK). Exit criteria: the spec passes against today's empty registry, and its
  denylist array is exported or otherwise reusable so Phase 2 imports the same list rather than
  retyping it.
  1. Write the failing test: import `ToolRegistry` from `./registry.js`; define
     `const WRITE_VERB_DENYLIST = ['create', 'update', 'patch', 'delete', 'exec', 'attach', 'portforward', 'escalate', 'bind', 'impersonate'] as const;`
     construct `new ToolRegistry([])` (empty — no handlers registered yet in Phase 0); assert
     `registry.toSpecs().map(s => s.name)` (the registry's actual enumeration method, confirmed by
     reading `registry.ts` directly — `toSpecs(): ToolSpec[]`, not `list()`/`getAll()`) returns no
     name that contains any denylisted verb (case-insensitive substring match).
  2. Run: `pnpm -F @orbital/core exec vitest run src/tools/registry-denylist.spec.ts` — Expected:
     PASS immediately (registry is empty — this establishes the contract's shape and gives Phase
     2 a red test the moment a write-verb tool is registered, it does not itself require new
     production code in Phase 0).
  3. Export `WRITE_VERB_DENYLIST` from this file (or move it to `registry.ts` as a named export)
     so Phase 2 imports the same constant instead of redefining it.
  4. Commit: `git add packages/core/src/tools/registry-denylist.spec.ts && git commit -m "test(core): add write-verb denylist contract test for ToolRegistry"`

- **P0.6 — CI workflow** (strategy: mvp_first): objective: typecheck/lint/test/audit run on every
  push/PR without needing any secret. Files: create `.github/workflows/ci.yml`. Dependencies:
  P0.1–P0.5 (needs a locally green `pnpm install && pnpm typecheck && pnpm lint && pnpm test` to
  replay). Allowed scope: this one file. Out-of-scope drift: no deploy/publish jobs (out of
  scope for all of `plan_v1.md`'s v1). Expected artifacts: `.github/workflows/ci.yml`. Required
  checks: the workflow is valid YAML and mirrors the exact local commands. Checkpoint type: none
  (AFK). Exit criteria: a local dry run of each step in the workflow (typecheck, lint, test,
  audit) matches what CI would run.
  1. Write `.github/workflows/ci.yml`:
     ```yaml
     name: CI
     on:
       push:
         branches: [main]
       pull_request:
     jobs:
       ci:
         runs-on: ubuntu-latest
         steps:
           - uses: actions/checkout@v4
           - uses: pnpm/action-setup@v4
             with:
               version: 10.22.0
           - uses: actions/setup-node@v4
             with:
               node-version: 22
               cache: 'pnpm'
           - run: pnpm install --frozen-lockfile
           - run: pnpm typecheck
           - run: pnpm lint
           - run: pnpm test
           - run: pnpm audit --audit-level=high
     ```
  2. Run locally: `pnpm install --frozen-lockfile` — Expected: exits 0 (proves the lockfile is
     committed and reproducible).
  3. Commit: `git add .github/workflows/ci.yml && git commit -m "ci: typecheck, lint, test, audit on push/PR"`

- **P0.7 — Decision doc, progress.md, session-handoff.md** [P with P0.6] (strategy: mvp_first):
  objective: record the fixed decisions, the evals-404 default, the Prometheus-extraction
  addendum, and the volkz-GitHub-repo follow-up. Files: create `docs/decisions/0001-runtime-and-reuse.md`,
  repo-root `progress.md`, repo-root `session-handoff.md`. Dependencies: conceptually depends on
  knowing the outcome of every prior task (what was ported, what defaults were applied) but has
  no file dependency — can be drafted alongside P0.6. Allowed scope: these 3 files. Out-of-scope
  drift: do not create the GitHub repo itself. Expected artifacts: 3 files. Required checks: none
  beyond human-readability; content accuracy is checked against the actual commits made in
  P0.0–P0.6. Checkpoint type: none (AFK). Exit criteria: all three files exist and name every
  decision this plan recorded as a Recommended Default or a fixed decision.
  1. Write `docs/decisions/0001-runtime-and-reuse.md` covering: (a) the fixed v1 decisions
     (TS/Node22/pnpm/vitest/tsup/no-Nx, exact 3-dep list, extraction-with-provenance rule,
     never-modify-sibling-repos, read-only-agents/TrustedToolRegistry/RBAC, in-process-tools);
     (b) `@ai-craft/evals` 404 on npm, decision to omit from Phase 0, flagged open before Phase
     2; (c) the Prometheus sink gap and the extraction resolution chosen (Differences From
     Agreement, above), **explicitly recorded as a TEMPORARY file, not a permanent extraction**:
     `packages/core/src/prometheus-sink.ts` exists only because published
     `@ai-craft/agent-observer@0.1.0` lacks a Prometheus sink; the intended fix is a separate task
     in the `ai-craft` repo to publish `@ai-craft/agent-observer@0.2.0` (which does have one), after
     which Orbital re-pins to `0.2.0` and **deletes `prometheus-sink.ts`/`prometheus-sink.spec.ts`
     in Phase 1**, importing `PrometheusExporter` directly from the package instead — note this as
     a tracked follow-up, not merely background color; (d) the `createModelRouter` fallback
     amendment: `fallback: 'byo' | 'fail'` (default `'fail'`) so cluster data never leaves the local
     model without an explicit operator opt-in — record this as the reason `plan_v1.md`'s "Decisions
     fixed for v1" model-routing line was updated; (e) the P0.4 step-0 type-shape diff requirement
     for `AgentRunEvent`/`Sink` between the published tarball and the local `ai-craft` tree, and
     that a mismatch aborts the extraction (record the outcome of that check here — match or
     abort-with-diff); (f) an "Objections raised at Phase 0" section — content: "None. All fixed
     decisions were verified consistent with the actual state of `../ai-craft` and `../shield` this
     session (commits, published npm versions, and export surfaces all matched the decisions as
     written)."
  2. Write repo-root `progress.md` (newest entry on top, per `../shield/progress.md`'s format):
     one dated entry per completed task cluster (P0.0 through P0.7), each with "What was done" +
     "Verified (commands + results)" sections containing the actual command output from each
     task's Run/Expected lines above.
  3. Write repo-root `session-handoff.md` (one screen, per `../shield/session-handoff.md`'s
     format): "Resume here" (Phase 0 complete, Phase 1 not started), "Active feature" (none —
     between phases), "Environment state" (deps installed, last verified green — reference the
     exit-gate commands below), "Landmines" (must include: "A private GitHub repo for this
     project needs to be created under the `volkz` GitHub account, not `david-gracia` — both
     accounts are already authenticated locally via `gh auth`. This was explicitly out of scope
     for Phase 0 and must not be attempted without being asked."), "Last updated" (today's date).
  4. Commit: `git add docs/decisions/0001-runtime-and-reuse.md progress.md session-handoff.md && git commit -m "docs: Phase 0 decision record, progress log, session handoff"`

- **P0.8 — Exit gate verification** (strategy: mvp_first): objective: run every accept/exit-gate
  line from `plan_v1.md` and the task context, record the verified output in `progress.md`'s final
  entry. Files: none new — verification only, plus a final `progress.md` append. Dependencies:
  P0.0–P0.7. Allowed scope: running commands and recording output; fixing anything they reveal
  broken (looping back into the relevant earlier task, not skipping ahead). Out-of-scope drift:
  none — this is the closing gate. Expected artifacts: `progress.md`'s final entry contains all
  five command outputs. Required checks: see the five commands below. Checkpoint type: none
  (AFK) — Phase 0 is declared done only once every line below is green and recorded. Exit
  criteria: all five commands exit 0 (or, for the `git status` sibling-repo checks, show no new
  changes) and are recorded verbatim in `progress.md`.
  1. Run: `pnpm install && pnpm typecheck && pnpm lint && pnpm test` — Expected: all green,
     including every ported/new spec (13 spec files total, matching this plan's own enumerated
     file lists: 6 from P0.2 — `registry.spec.ts`, `trust.spec.ts`, `compress.spec.ts`,
     `budget.spec.ts`, `context-gate.spec.ts`, `compact.spec.ts`; 3 from P0.3 — `index.spec.ts`
     for audit-log, `decision-block.spec.ts`, `evaluator.spec.ts` [`policy-schema.ts` has no spec,
     per step 12]; 3 from P0.4 — `prometheus-sink.spec.ts`, `run-observer.spec.ts`,
     `model-router.spec.ts`; 1 from P0.5 — `registry-denylist.spec.ts`).
  2. Run: `pnpm audit` — Expected: no high/critical advisories.
  3. Run: `cat packages/core/package.json` — Expected: `dependencies` block is exactly
     `@ai-craft/agent-llm`, `@ai-craft/agent-observer`, `json-canonicalize` (no `zod`, no
     `tokentracker`, no `evals`, no `tslib`).
  4. Run: `grep -r "workspace:\|file:" packages/*/package.json` — Expected: no matches.
  5. Run: `cd ../ai-craft && git status --porcelain` and `cd ../shield && git status --porcelain`
     and `cd ../pulse && git status --porcelain` — Expected: each shows only the pre-existing
     uncommitted changes already present before this work started (recorded this session:
     `ai-craft` had modified `docs/craftflow.md` and two skill files plus several untracked
     files; `shield` had two untracked plan docs; `pulse` was clean) — confirms this work added
     nothing new to any sibling repo.
  6. Append the results of all five commands to `progress.md` as the final Phase 0 entry, dated
     today, titled "Phase 0 exit gate — all accept lines verified."
  7. Commit: `git add progress.md && git commit -m "docs: record Phase 0 exit gate verification"`

### Phase Autonomy Classification
| Phase | Checkpoint Type | Classification | Reason |
|---|---|---|---|
| P0.0 | none | AFK | Mechanical git init, no decision content |
| P0.1 | none | AFK | Scaffold config; the one `[CHECKPOINT]` (`moduleResolution`) is a low-risk informational flag, not a blocking decision |
| P0.2 | none | AFK | Direct file ports with pre-existing upstream tests; import rewrites are fully specified above |
| P0.3 | none | AFK | Same as P0.2; `tslib`/`@shieldhq/*` rewrites fully specified above |
| P0.4 | none | AFK | New composition code follows TDD steps fully specified above; the one `[CHECKPOINT]` (Prometheus extraction) is informational, resolution already chosen and justified |
| P0.5 | none | AFK | Single mechanical contract test against an empty registry |
| P0.6 | none | AFK | CI mirrors already-verified local commands exactly |
| P0.7 | none | AFK | Documentation of decisions already made in prior phases, not new decisions |
| P0.8 | none | AFK | Verification-only; any failure loops back into the specific earlier task that produced it, not a new decision point |

### Acceptance Checks
- `pnpm install && pnpm typecheck && pnpm lint && pnpm test` → exit 0, all specs green.
- `pnpm audit` → no high/critical.
- `cat packages/core/package.json` → dependencies exactly `@ai-craft/agent-llm`,
  `@ai-craft/agent-observer`, `json-canonicalize`.
- `grep -r "workspace:\|file:" packages/*/package.json` → no matches.
- `git status` in `../ai-craft`, `../shield`, `../pulse` → no new changes beyond what was
  already present before this work started.
- `docs/decisions/0001-runtime-and-reuse.md`, `progress.md`, `session-handoff.md` all exist and
  are accurate (session-handoff.md flags the `volkz` GitHub repo action item; 0001 records the
  evals-404 default and the Prometheus-extraction addendum).

### Risks And Mitigations
| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| `pnpm add`-resolved devDependency versions (typescript/vitest/tsup/eslint) introduce a breaking config surprise not anticipated by this plan | 2 | 2 | 4 | Task 1 records resolved versions in `progress.md`; `tsc --noEmit` run immediately after install catches config mismatches before any extraction work begins |
| Extracted `jsonl-store.ts`'s process-level `exit`/`SIGINT`/`SIGTERM` handler registration misbehaves under vitest's worker-thread model | 2 | 3 | 6 | Its own upstream spec (`index.spec.ts`) already exercises this; if vitest's environment interacts badly, the ported spec will fail loudly at Task P0.3 step 8, not silently at exit-gate time |
| `moduleResolution: "bundler"` default (Recommended Default) turns out to conflict with a later phase's needs (e.g. a bundler-unaware tool in Phase 4's Helm/server work) | 2 | 2 | 4 | Documented as a Durable Decision in this plan's header so later PLAN passes inherit it deliberately rather than rediscovering it; low switching cost since it only affects `tsconfig.json`, no source files depend on the resolution mode itself |
| `@ai-craft/agent-llm`'s `0.1.1` and `agent-observer`'s `0.1.0` diverge further from the local `0.2.0` tree before Phase 1/2 need newer features | 2 | 3 | 6 | Out of scope for Phase 0 (no `plan_v1.md` phase requires the newer APIs yet); `docs/decisions/0001` records the version gap so a future re-pin is a deliberate decision, not surprise drift |
| A ported spec assumes a Node built-in behavior that differs slightly between the sibling repos' Node version and Orbital's Node 22.22.0 | 1 | 2 | 2 | Both sibling repos already declare `"engines": {"node": ">=20.0.0"}` or `>=22.0.0`; Orbital pins the same major (22); low probability of a real mismatch |

### Summary
- Plan saved: `docs/plans/2026-09-08-plan-phase-0-scaffold-extraction-plan.md`
- Phases: 9 (P0.0–P0.8)
- Risks: 4 identified
- Key decisions: Prometheus-sink extraction (closes a real dependency gap), `moduleResolution:
  "bundler"`, literal repo-root `progress.md`/`session-handoff.md` (not craftflow-managed),
  git-init-first as Task 0

### Recommended Skills for BUILD (SKILL_HINTS for Router)
- None beyond craftflow's own `test-driven-development`/`code-generation` — this is plain
  TypeScript/Node scaffolding, no React/MongoDB/etc. complementary skill applies from this
  project's `CLAUDE.md`.

### Confidence Score: 88/100
- File paths and import graphs verified directly from the actual sibling-repo source this
  session (not trusted from the fit-audit doc, which was found to be wrong about
  `agent-observer`'s sink set) (+25 for concrete file:line-equivalent grounding).
- Edge cases largely inherited from already-tested upstream specs; the two genuinely new pieces
  (`model-router.ts`, `run-observer.ts`) have explicit TDD steps and edge-case coverage
  (local-success / local-failure-fallback) (+18, not full +20 since the exact `LLMClient`
  method signatures used by the fallback wrapper are inferred from the published type, not
  hand-verified against a real running local/byo client in this planning pass).
- Test commands are specific and scoped per task, not just "run the suite" (+20).
- Risk mitigations defined for all 4 identified risks (+20).
- File paths are exact throughout (+15).
- Deducted: devDependency exact versions are deliberately left unpinned (resolved at `pnpm add`
  time) rather than guessed, which is honest but means one implementation detail is not fully
  nailed down in advance.

**Key Assumptions**:
- `pnpm add -D -w typescript vitest tsup eslint typescript-eslint` resolves to versions
  compatible with Node 22 / ESM / `moduleResolution: bundler` without further config tuning
  (inferred, not proven — flag in `progress.md` if `tsc`/`eslint` need extra flags).
- (Resolved, no longer an open assumption) The `ToolRegistry` ported from `ai-craft` exposes
  `toSpecs(): ToolSpec[]` as its enumeration method — confirmed directly against
  `../ai-craft/packages/agent-loop/src/tools/registry.ts` line 32 during this revision; P0.5 uses
  this exact method name.

### Findings
- The fit-audit doc's `agent-observer` capability description ("sinks for Prometheus, OTel,
  HTTP, alerts, archive") is only true of the local, unpublished `0.2.0` `ai-craft` tree — the
  published, pinned `0.1.0` version this project actually depends on lacks the Prometheus (and
  OTel, and archive) sinks entirely. This plan's Task P0.4 resolves the immediate Prometheus gap
  via extraction; the OTel/archive gap is not needed by any Phase 0 deliverable and is left
  unaddressed (out of scope).
- `shield`'s `evaluator`/`decision-block`/`policy-schema` packages each declare `tslib` as a
  dependency but zero files in any of the three actually import it — confirmed via
  `grep -rn "tslib"` across all four extraction source directories returning no matches. Stripping
  it per the existing instruction is a true no-op, not a risk.
- Orbital has no git repository yet — this was not called out anywhere in the task context and
  is added as Task P0.0.

### Task Status
- Follow-up tasks created: None (craftflow does not create execution tasks from a PLAN — router
  creates them from this approved plan).
- **CRITICAL:** Now execute the `TaskUpdate` tool to mark `{TASK_ID}` as completed. Do not just
  write completed.

**Note:** the Task ID supplied for this run is the literal placeholder
`n/a — task-tool fallback active (capabilities.task_tools_available=false)`, which per the
Task Completion instructions indicates task-tooling is not available in this session. No
`TaskUpdate` call is made; this is stated plainly rather than silently skipped.
