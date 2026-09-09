# Phase 4 — Server, UI, Helm Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task using TDD where a task has behavior to
> prove (VerdictStore polling, orbit-status derivation, REST/SSE contracts, RBAC/NetworkPolicy
> shape). Boilerplate scaffolding tasks (Vite init, Dockerfiles, Helm skeleton) are followed
> literally but do not need a RED step.
> **Design:** `docs/plans/2026-09-09-phase-4-server-ui-helm-design.md` (full spec — read first).
> **Screen field specs (source of truth for API/UI shape):** `docs/screens/verdict-detail-fields.md`,
> `docs/screens/orbital-view-fields.md`.
> **Intent contract:** `plan_v1.md` Phase 4 section (line 59-61).

**Goal:** Ship `packages/server` (NestJS REST + SSE reading the Phase 0-3 evidence log),
`packages/ui` (React + Vite dark control room, single real Workloads orbit), and `charts/orbital`
(Helm chart: RBAC, NetworkPolicy, Deployment, Service, values.yaml) so `helm install orbital
charts/orbital` on `kind` brings the whole stack up and shows a planted incident's verdict live.

**Architecture:** One Helm Deployment (`orchestrator`) runs two containers sharing an `emptyDir`
volume for the JSONL evidence log: `orchestrator` (the Phase 3 scheduler + fan-out, now given a
real `main.ts` process entrypoint that also compiles `values.yaml`'s `policy` section into a
`PolicyArtifact` at startup) and `server` (new NestJS app, read-only against the same file,
serving `/api/verdicts`, `/api/verdicts/:id`, `/events` SSE, and the built `packages/ui` static
assets). A ClusterIP `Service` exposes the `server` container. RBAC is a namespaced `Role`
(pods/pods-log/deployments/events/rolebindings, scoped to the namespace the orbit watches) plus a
cluster-scoped `ClusterRole` (clusterrolebindings only), both bound to one ServiceAccount
`orbit-workloads` — matching the RBAC accept line's literal identity name. A `NetworkPolicy`
restricts the orchestrator pod's egress to DNS, the Kubernetes API server, and the two model
endpoints (realized, for the `kind` exit gate, as new in-cluster stub-server Deployments in the
`orbital-evals` namespace, since vanilla `NetworkPolicy` cannot match egress by external FQDN).

**Tech Stack:** NestJS (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`,
`@nestjs/serve-static`, `reflect-metadata`, `rxjs`) for `packages/server`; React + Vite for
`packages/ui`; Helm 3 + `kubeconform` + `kind` for `charts/orbital`'s exit gate. TypeScript, Node
22, pnpm workspaces, vitest — no Nx (unchanged project-wide constraint).

**Prerequisites:** Phase 0-3 complete (`@orbital/core`'s `JsonlAuditStore`/`appendVerdict`/
`parseVerdictFromEntry`/`Verdict` schema; `@orbital/orbit-workloads`'s tools/registry/
investigations; `@orbital/orchestrator`'s `triggerRun`/`startScheduler`/delivery — all verified
green per `progress.md`). `docker`, `kind`, `helm`, `kubeconform`, `kubectl` available on the
build/CI machine for P4.10-P4.11 (external CLI tools, not npm dependencies — no ADR needed).

**Durable Decisions (apply across all sub-phases below):**
1. Server framework: NestJS, Express adapter (`@nestjs/platform-express`) — Nest's native `@Sse()`
   decorator has no ergonomic gap that would favor Fastify (verified by writing the SSE
   controller in P4.3), so the design doc's "default to Express unless a concrete reason favors
   Fastify" resolves to Express. ADR: `docs/decisions/0004-nestjs-server-framework.md`.
2. `packages/ui` is React + Vite (already fixed by `plan_v1.md`'s own repo layout, Phase 0) — still
   gets its own ADR per `docs/decisions/0003-kubernetes-client.md`'s own precedent ("the rule has
   no 'already named in plan_v1.md' exception"). ADR: `docs/decisions/0005-react-vite-ui.md`.
3. Evidence-log sharing: `orchestrator` and `server` run as two containers in **one** Pod
   (Deployment `orchestrator`), sharing an `emptyDir` volume at `/data` — never a
   `PersistentVolumeClaim` (`kind`'s default `local-path-provisioner` is `ReadWriteOnce` and
   node-scoped, which is unnecessary complexity here since same-pod containers already share a
   filesystem trivially). `JsonlAuditStore`'s own doc comment already anticipates this exact
   read-only-second-instance shape (see Codebase Reality Check).
4. RBAC identity: the ServiceAccount is named `orbit-workloads` regardless of Deployment
   topology, because that is the literal identity the RBAC accept line checks
   (`system:serviceaccount:orbital:orbit-workloads`) and the identity that actually performs the
   K8s reads (via the in-process `@orbital/orbit-workloads` library call inside the
   `orchestrator` container).
5. `values.yaml`'s `policy` section is compiled into a `PolicyArtifact` at orchestrator startup
   (per `plan_v1.md`'s top-level fixed decision "Policy is a Helm `values.yaml` section compiled
   at startup into a `PolicyArtifact`" and `workloads-policy.ts`'s own comment "consumed by Phase
   4 Helm values") via a small, additive, backward-compatible signature change to
   `createWorkloadsTrustedRegistry()` (P4.4).
6. UI is served as static assets by the `server` NestJS app (`@nestjs/serve-static`) — no
   separate `ui` Deployment/Service. `plan_v1.md`'s Phase 4 accept-line text never mentions a `ui`
   Deployment, and this is the simplest way to give the UI a single reachable Service without a
   second ingress/proxy layer.

---

## Human Layer

### Executive Summary
- Build `packages/server` (NestJS, read-only against the Phase 3 evidence log), `packages/ui`
  (React + Vite, dark control room, single real Workloads orbit per this session's resolved
  decision), and `charts/orbital` (Helm: RBAC, NetworkPolicy, one combined Deployment, Service,
  values.yaml) — the last leg of `plan_v1.md` v1.
- The codebase has zero deployable process today (orchestrator/orbit-workloads are only ever
  invoked directly from vitest integration specs); this phase must also build a real `main.ts`
  CLI entrypoint for the orchestrator and Dockerfiles — not just the 3 packages plan_v1.md names.
  This is the single biggest gap between "what plan_v1.md says to build" and "what actually
  exists," and it's resolved architecturally in this plan, not left as a silent narrowing.

### What I Verified vs What Still Needs Confirmation
- **Confident because:** read the real `Verdict`/`AuditStore`/`appendVerdict`/
  `parseVerdictFromEntry` APIs (`packages/core/src/verdict/verdict-log.ts`,
  `packages/core/src/audit-log/jsonl-store.ts`), the real `triggerRun`/`RunConfig`/`startScheduler`
  signatures (`packages/orchestrator/src/run.ts`, `scheduler.ts`), the real tool/registry/policy
  wiring (`packages/orbit-workloads/src/kube-client.ts`, `policy/create-trusted-registry.ts`,
  `policy/workloads-policy.ts`), the real planted-incident namespace/labels
  (`evals/src/fixtures/namespace.yaml`, `evals/src/incidents/*.yaml` — namespace
  `orbital-evals`), the two screen field-spec docs, and this project's ADR format/precedent
  (`docs/decisions/0001`, `0003`).
- **Still needs confirmation (BUILD-time, not a plan blocker):** exact `@nestjs/*`, `react`,
  `vite` version pins — verify via `npm view <pkg> dist-tags` at BUILD time, same as ADR 0003's
  own precedent for `@kubernetes/client-node`. Listed under Recommended Defaults, not Open
  Decisions, since the *architecture* doesn't depend on the exact minor/patch version.
- **Key risks:** vanilla `NetworkPolicy` cannot match egress by external hostname (only
  ipBlock/podSelector/namespaceSelector) — resolved by deploying the model stub servers
  in-cluster for the exit gate (P4.10) rather than relying on FQDN matching; `JsonlAuditStore`'s
  advisory lock already documents "a read-only instance... will also trigger this warning; that
  is an expected, documented trade-off" for exactly this phase's read/write split.

### Request Summary
Produce a saved, gated execution plan for `plan_v1.md` Phase 4 (Server, UI, Helm), building on
completed Phases 0-3, so BUILD can execute it without asking clarifying questions.

### Requirements Snapshot
- `packages/server`: `GET /api/verdicts`, `GET /api/verdicts/:id`, `GET /events` (SSE), built on
  NestJS, reading from the existing `JsonlAuditStore`, never writing to it.
- `packages/ui`: React + Vite, dark control room, two screens (orbital view, verdict detail) per
  the two field-spec docs, orbits as satellites with live status, single real Workloads orbit
  (no fabricated Identity/Network/Posture nodes).
- `charts/orbital`: Helm chart — Deployments for orchestrator + orbit-workloads investigation
  code, one ServiceAccount + Role per orbit (`get/list/watch` only), NetworkPolicy allowing only
  the API server and the two model endpoints, `values.yaml` with `models.local`, `models.byo`,
  `policy`, `delivery`.
- Accept lines (verbatim, `plan_v1.md` line 61): `helm install orbital charts/orbital` on `kind`
  brings up the stack; the UI shows the workloads orbit live and a planted incident's verdict
  within one scheduling interval; `helm lint` and a `kubeconform` check pass; RBAC verified with
  `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads` showing no write
  verbs.

### Constraints Snapshot
- TypeScript, Node 22, pnpm workspaces, vitest, no Nx (`orbital/CLAUDE.md`).
- Any new runtime dependency needs a `docs/decisions/` ADR naming the rejected alternative(s),
  with no "already named in plan_v1.md" exception (`docs/decisions/0003-kubernetes-client.md`'s
  own precedent).
- Agents stay read-only; RBAC is `get/list/watch` only, one ServiceAccount per orbit.
- Never modify `../ai-craft`, `../shield`, `../pulse`.
- Every verdict is already appended to the hash-chained evidence log before delivery (Phase 3) —
  this phase must not bypass or duplicate that; `packages/server` only ever reads.
- `packages/server` and `packages/ui` currently contain only placeholder `README.md`; `charts/
  orbital` does not exist at all — build all three from scratch.

### In Scope
- `packages/server` (VerdictStore polling service, REST controllers, SSE controller, static UI
  serving, unit + Nest-testing-module tests).
- `packages/ui` (Vite + React scaffold, API client, orbital view screen with 1 real orbit node,
  verdict-detail screen, SSE live-update wiring).
- `packages/orchestrator`: new `src/main.ts` CLI entrypoint wiring env/`values.yaml`-sourced
  config into `triggerRun`/`startScheduler`; `tsup.config.ts` entry update.
- `packages/orbit-workloads`: small additive change to `createWorkloadsTrustedRegistry()` to
  accept an optional runtime `PolicyArtifact` override (default unchanged).
- `charts/orbital`: Chart.yaml, values.yaml, ServiceAccount, Role, ClusterRole + bindings,
  NetworkPolicy, ConfigMap (compiled policy), Deployment, Service.
- Two new Dockerfiles (`packages/orchestrator/Dockerfile` building the combined orchestrator+
  server image is wrong — see Decision below; actually: `Dockerfile.orchestrator-server` at repo
  root building both containers' shared image) and a new `evals/src/stub-servers/serve.ts` +
  Dockerfile so the exit gate can deploy real, in-cluster model-endpoint stubs.
- `evals/src/exit-gate-phase4.integration.spec.ts` + a setup shell script proving all 4 accept
  lines against a real `kind` cluster.
- Two new ADRs: `0004-nestjs-server-framework.md`, `0005-react-vite-ui.md`.

### Out Of Scope
- A second orbit (Identity/Network/Posture) — per this session's resolved decision.
- Any change to `../ai-craft`, `../shield`, `../pulse`.
- `packages/core` follow-ups already deferred in project memory (verdict-log.spec.ts timeout,
  `PrometheusExporter` HTTP-listener-per-tick leak, verdict-ID collision suffix) — real, but not
  gating this phase's own accept lines. The `PrometheusExporter` leak becomes a live concern once
  Helm runs the scheduler continuously; flagged under Risks, not fixed here (design doc's own
  Out-of-Scope call).
- A weekly-report endpoint (`orbital-view-fields.md` explicitly allows deferring this).
- An on-demand (non-interval) trigger endpoint for the scheduler — `plan_v1.md`'s Phase 3 body
  text mentions "interval + on-demand trigger" but Phase 3's own accept lines never required it
  and it was never built; Phase 4's accept lines don't require it either. Documented under
  Plan-vs-Code Gaps, not silently expanded into this phase's scope.
- Production-grade secrets handling for `models.local.apiKey`/`models.byo.apiKey` (plaintext in
  `values.yaml` for v1/demo-scale, matching the project's existing documented trade-offs for
  `JsonlAuditStore`'s advisory lock and `hmacKey`). Flagged as a Phase 5 hardening item.
- Precise fidelity for the "router legend" (local-triage-dismissed/escalated-to-LLM/24h-cost) and
  top-bar 24h aggregate counters — `orbital-view-fields.md` marks the top-bar counters as pure
  page chrome with no backing schema; the router legend gets a best-effort derived computation
  (not accept-line-gating).

### Planning Mode
- Plan mode: `execution_plan`
- Verification rigor: `standard`

### Open Decisions
- None. (See Differences From Agreement for every place this plan resolves a design-doc/`plan_v1.md`
  ambiguity itself, with rationale, rather than leaving it open — each resolution keeps all 4
  accept lines satisfiable, so none rises to a blocking Open Decision.)

### Differences From Agreement
1. **One combined Deployment (`orchestrator`, 2 containers), not literally two separate
   "orchestrator" and "orbit-workloads" Deployments.** `packages/orbit-workloads` has no
   standalone process/service boundary today — it is a pure library invoked in-process by
   `triggerRun()` (`packages/orchestrator/src/run.ts` imports `runInvestigation` directly). A
   second, genuinely-separate Deployment running the same image would have no distinct code path
   to execute. The RBAC accept line only requires a ServiceAccount literally named
   `orbit-workloads` to exist with correct RBAC — it does not require a second running pod. This
   plan satisfies the literal accept line and the RBAC *intent* (minimal per-orbit blast radius)
   by naming the ServiceAccount for the orbit doing the K8s reads, mounted into the pod that
   actually performs them.
2. **`packages/server` is a second container in the same Pod as `orchestrator`, not its own
   Deployment**, sharing an `emptyDir` volume for the JSONL evidence log. Avoids any
   `ReadWriteMany` PVC question on `kind`'s `ReadWriteOnce` default StorageClass.
3. **UI is served as static assets from `packages/server`** (`@nestjs/serve-static`), not a
   separate `ui` Deployment/Service/Ingress — `plan_v1.md`'s Phase 4 accept-line text never
   mentions a `ui` Deployment.
4. **`packages/server` builds via `tsc` (emitting JS), not `tsup`** — every other package in
   this repo uses `tsup`, but NestJS's decorator-metadata emission is a standard, well-supported
   `tsc` feature and adding `tsup` support for it is unproven/extra risk; `tsc` avoids the
   ESM/decorator-metadata interop question entirely. `packages/server/tsconfig.json` adds
   `experimentalDecorators`/`emitDecoratorMetadata` as package-local overrides (`tsconfig.base.json`
   is untouched, consistent with how every package already extends-and-overrides).
5. **`createWorkloadsTrustedRegistry()` gets a small additive second parameter** (`policy?:
   PolicyArtifact`, defaulting to the existing hardcoded `WORKLOADS_POLICY`) so
   `values.yaml`'s `policy` section can actually reach the evaluator at startup, per
   `plan_v1.md`'s own fixed decision and `workloads-policy.ts`'s own "consumed by Phase 4 Helm
   values" comment. Backward-compatible: every existing Phase 2/3 call site is unaffected.
6. **NetworkPolicy egress to `models.local`/`models.byo` is realized via `podSelector`/
   `namespaceSelector`, not FQDN matching** — vanilla Kubernetes `NetworkPolicy` has no
   FQDN-egress primitive (that requires a CNI extension like Cilium, not assumed present). For
   the `kind` exit gate this means the model-endpoint stubs must run as real in-cluster
   Deployments (P4.10), which also happens to be the only way the orchestrator pod could reach
   them once NetworkPolicy is enforced at all.
7. **Added `docs/decisions/0005-react-vite-ui.md`**, not explicitly requested by this session's
   task text, but required by `docs/decisions/0003-kubernetes-client.md`'s own "no exception"
   precedent for dependencies already named in `plan_v1.md`.

### Recommended Defaults
- Exact `@nestjs/core`/`@nestjs/common`/`@nestjs/platform-express`/`@nestjs/serve-static`
  version pins: verify latest stable via `npm view @nestjs/core dist-tags` at BUILD time (ADR
  0003 precedent), record in the ADR.
- Exact `react`/`react-dom`/`vite`/`@vitejs/plugin-react` version pins: same BUILD-time
  verification pattern.
- `network.kubernetesServiceCIDR` default `10.96.0.1/32` (kind's default cluster Service CIDR's
  first address) — override-able in `values.yaml` for non-`kind` clusters.
- `orchestrator.scheduleIntervalMs` default `60000` for a real install; the exit gate's own
  values override sets it lower (e.g. `15000`) for fast test feedback.

---

## Execution Contract Layer

### Codebase Reality Check
- **Verified files/surfaces:** `packages/core/src/verdict/verdict-log.ts` (`appendVerdict`/
  `parseVerdictFromEntry`, the ONLY bridge between `Verdict` and `AuditStore`), `packages/core/
  src/audit-log/jsonl-store.ts` (`JsonlAuditStore.read(range)`/`.append()`/`.verifyChain()`, plus
  its own doc comment explicitly anticipating a "read-only instance (e.g. a dashboard-serving
  gateway reading the same file a proxy writes to)"), `packages/core/src/verdict/verdict.ts`
  (`VerdictSchema`, `orbitsInvolved()`), `packages/orchestrator/src/run.ts` (`RunConfig`/
  `RunResult`/`triggerRun`), `packages/orchestrator/src/scheduler.ts` (`startScheduler`),
  `packages/orchestrator/src/delivery/{slack,webhook}.ts` (`SlackDeliveryOpts`/
  `WebhookDeliveryOpts`), `packages/orbit-workloads/src/kube-client.ts` (`createKubeClients`),
  `packages/orbit-workloads/src/policy/create-trusted-registry.ts` (hardcodes
  `createEvaluator(WORKLOADS_POLICY)` at module scope today), `packages/orbit-workloads/src/
  policy/workloads-policy.ts` (`WORKLOADS_POLICY: PolicyArtifact`, comment: "consumed by Phase 4
  Helm values"), `packages/orbit-workloads/src/model-tier/model-tier.ts` (`createTriageClient`),
  `evals/src/exit-gate-phase3.integration.spec.ts` (the exact `triggerRun` wiring template),
  `evals/src/fixtures/namespace.yaml` + `evals/src/incidents/*.yaml` (namespace `orbital-evals`,
  label `orbital.dev/incident-id`), `evals/src/stub-servers/{local-triage-stub,byo-verdict-stub}.ts`
  (both hardcode `server.listen(0, ...)` — ephemeral port, needs a small additive `port` option
  to run as a fixed-port container), `docs/decisions/0001-runtime-and-reuse.md` and `0003-
  kubernetes-client.md` (ADR format/precedent), `pnpm-workspace.yaml` (`packages: [packages/*,
  evals]` — `packages/server`/`packages/ui` are auto-included; `charts/` is not an npm package,
  needs no workspace entry), `tsconfig.base.json` (no `experimentalDecorators`/
  `emitDecoratorMetadata` today — must be added as a `packages/server`-local override), root
  `package.json`/`.github/workflows/ci.yml` (`pnpm -r run {typecheck,lint,test}`, `pnpm audit
  --audit-level=high` — new packages must expose the same 3 scripts to stay covered by CI without
  a CI file change).
- **Existing patterns/constraints:** every package: `"type": "module"`, `tsup` ESM build (server
  deviates, see Differences From Agreement #4), `vitest.config.ts` with `globals: true`,
  `tsconfig.json` extends `../../tsconfig.base.json`. ADR format: `# 000N — Title`, `Status:
  accepted, DATE.`, `## Context`, `## Decision`, `## Rejected alternatives`.
- **Pressure points/contradictions:** (1) no deployable process exists for orchestrator/orbit-
  workloads today — resolved by P4.5's new `main.ts`; (2) `createWorkloadsTrustedRegistry()`
  cannot accept a runtime policy today — resolved by P4.4's additive signature change; (3) the
  design doc's "orchestrator + orbit-workloads Deployments" (plural) doesn't map onto the actual
  code's in-process library-call architecture — resolved via Differences From Agreement #1; (4)
  `JsonlAuditStore` is a local-filesystem store with no distributed-locking guarantee — resolved
  via same-pod `emptyDir` sharing (Durable Decision 3), which is also the scenario the store's own
  doc comment already names as an accepted trade-off.

### Living Spec Reconciliation
- None. No `living-spec` key found in `orbital/CLAUDE.md`'s Doc Targets (the file has no `## Doc
  Targets` section at all).

### Plan-vs-Code Gaps
| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| `packages/orchestrator`/`packages/orbit-workloads` have zero standalone process entrypoints — only invoked directly from vitest specs. | Build `packages/orchestrator/src/main.ts`, a real long-running process. | Nothing exists to containerize/deploy today. | P4.5 builds `main.ts`; P4.10 builds the Dockerfile. |
| `createWorkloadsTrustedRegistry()` hardcodes `createEvaluator(WORKLOADS_POLICY)` at module scope — no runtime override path. | `values.yaml`'s `policy` section must reach the evaluator at startup (`plan_v1.md` fixed decision). | Without a code change, `values.yaml policy` would be decorative only. | P4.4: additive `policy?: PolicyArtifact` param, default unchanged. |
| `evals/src/stub-servers/{local-triage-stub,byo-verdict-stub}.ts` hardcode `listen(0, ...)` (ephemeral port). | Exit gate needs these running as real, fixed-port, in-cluster Deployments. | Can't containerize an ephemeral-port server predictably. | P4.10: additive `port` option (default `0`, unchanged for existing test callers), plus a new `serve.ts` container entrypoint. |
| `plan_v1.md` Phase 4 body text says "orchestrator + orbit-workloads Deployments." | This plan ships one combined Deployment. | Literal deviation from body text (not from any accept line). | Differences From Agreement #1; rationale grounded in the in-process library-call architecture. |
| Vanilla Kubernetes `NetworkPolicy` has no FQDN-egress primitive. | "NetworkPolicy allowing only ... the two model endpoints." | Cannot literally allow-list "the two model endpoints" if they're external hostnames. | Differences From Agreement #6: podSelector/namespaceSelector against in-cluster stub Services for the exit gate; documented as a real, non-`kind`-portable limitation for a future production install. |
| `JsonlAuditStore` has no OS-level file lock, only a same-process advisory lock; a second, read-only instance is already documented as an accepted trade-off. | `server` reads the same file `orchestrator` writes. | Confirms — not a new risk — the existing documented trade-off applies exactly here. | No code change needed; P4.1's `VerdictStoreService` treats read errors/partial lines the same way `JsonlAuditStore.read()` already does (skips corrupt lines, never throws on ENOENT). |

### Assumption Ledger
- **Proven by code:** `Verdict`/`AuditEntry`/`AuditStore` shapes; `appendVerdict`/
  `parseVerdictFromEntry` are the only bridge; `JsonlAuditStore.read({fromSeq})` supports
  incremental polling; `createWorkloadsTrustedRegistry`'s current hardcoded policy; the eval
  namespace/label scheme; the ADR format.
- **Inferred:** no auth/access-control layer needed for `packages/server`/`packages/ui` in v1 —
  the design doc's "Users" section frames this as an internal SRE/security tool and neither
  screen spec nor `plan_v1.md` mentions auth anywhere; "orbit status" (has-finding vs. clear) is
  derived from the most recent unresolved (`Open`/`Investigating`) verdict touching that orbit in
  its `timeline` — the screen spec describes the rendering but not the exact derivation rule.
- **Needs user confirmation (non-blocking, safe default applied):** exact `@nestjs/*`/`react`/
  `vite` version pins (Recommended Defaults); whether a future non-`kind` production install can
  tolerate the podSelector-based NetworkPolicy model-endpoint rule (documented limitation, not
  gating this phase's `kind`-only accept line).

### Fresh Review Resolution
- **Accepted findings (pass 1 of the 2-automatic-pass PLAN gate):**
  1. [BLOCKING] P4.11 Step 4 falsely claimed `evals/vitest.integration.config.ts`'s `include`
     was "already a recursive glob"; it is a hardcoded 2-entry array. Fixed: Step 4 now
     explicitly adds `'src/exit-gate-phase4.integration.spec.ts'` as a third array entry and the
     false claim is removed.
  2. [BLOCKING] P4.1 Step 1's `makeVerdict()` helper and P4.7 Step 1's `VerdictDetail.spec.tsx`
     fixture built `timeline` entries missing the required `detail: z.string()` field
     (`TimelineEntrySchema`, `packages/core/src/verdict/timeline-entry.ts`), which fails
     `tsc --noEmit` and `VerdictSchema.parse()` at runtime. Fixed: all 3 timeline-entry literals
     across both fixtures now include `detail`.
  3. [BLOCKING] P4.1/P4.2/P4.3's Nest unit-test specs load `@Injectable()`/`@Controller()`/
     `@Sse()`-decorated classes without ever importing `main.ts`'s `reflect-metadata` bootstrap,
     and `packages/server/vitest.config.ts` had no `setupFiles`. Fixed: P4.0 Step 3 now creates
     `packages/server/vitest.setup.ts` (`import 'reflect-metadata';`) and wires it via
     `setupFiles` in `vitest.config.ts`; confirmed `packages/orchestrator`/`packages/
     orbit-workloads` use no decorators and need no equivalent change.
  4. [ADVISORY] P4.11 Step 2's RBAC check ran `kubectl auth can-i --list
     --as=system:serviceaccount:orbital:orbit-workloads` with no `-n`, which only checks
     cluster-scoped grants plus the caller's default namespace, not the namespaced `Role` (P4.8
     Step 5, bound in `{{ include "orbital.watchNamespace" . }}` = `orbital-evals` for this exit
     gate). Fixed: added a `WATCH_NAMESPACE` constant and `-n ${WATCH_NAMESPACE}` to the actual
     exit-gate command; added a matching Risks And Mitigations row; Acceptance Checks now notes
     the literal `plan_v1.md` text (no `-n`) is cited verbatim but is not the gating check.
- **Rejected findings:** None.
- **Untouched per reviewer's explicit scope note:** the planner's 3 prior self-fixes (Helm
  `volumes:` duplicate key, invalid `kind get kubeconfig-path`, `--set` dotted-key escaping) were
  separately confirmed correct by the reviewer and were not re-litigated in this pass.

### Current State
`packages/server/README.md` and `packages/ui/README.md` are placeholders only. `charts/` does not
exist. `packages/orchestrator`/`packages/orbit-workloads` are fully built, tested, and proven
against a real `kind` cluster (Phase 3 exit gate) but only ever invoked from vitest specs, never
as a standalone process.

### Alternatives
- **Fastify adapter for NestJS** instead of Express: lighter, native SSE plugin ecosystem —
  rejected because Nest's own `@Sse()` decorator already works transport-agnostically on the
  default Express adapter (proven by writing P4.3's controller), so there is no concrete ergonomic
  gain, and Express is Nest's better-documented, lower-risk default.
- **Two separate Deployments with a real orchestrator→orbit-workloads HTTP/RPC boundary**
  (splitting the in-process library call into a genuine network service): the literal reading of
  `plan_v1.md`'s Phase 4 body text — rejected for this phase because it is a large, unplanned
  architecture change (a new API contract, new auth-between-services question, new failure mode)
  that no accept line requires, and the design doc's own Architecture section never proposes it
  either.
- **A `PersistentVolumeClaim` shared between separate `orchestrator` and `server` Deployments**
  instead of one combined Deployment: would work on `kind`'s single default node but relies on an
  implicit, undocumented same-node scheduling assumption and `ReadWriteOnce` semantics that don't
  generalize — rejected in favor of the simpler, always-correct same-pod `emptyDir` share.

### Drawbacks
- Same-pod coupling of `orchestrator` and `server` means a crash in one container's image pull
  or crash-loop can block the other's `Service` from ever becoming Ready (they share one Pod's
  readiness) — acceptable for a v1/demo-scale chart, flagged as a Phase 5 hardening item if a
  design partner needs independent scaling of read traffic vs. investigation throughput.
- Plaintext `apiKey` values in `values.yaml` are not production-grade secret handling — flagged,
  not fixed, consistent with the project's own precedent of naming known trade-offs rather than
  silently expanding scope.

### Critical-Path Verification Design
- Behavior contract: Not required (`VERIFICATION_RIGOR=standard` — no security-sensitive
  calculation, concurrency, or irreversible-migration logic is introduced; RBAC is enforced by
  Kubernetes itself and proven by a real `kubectl auth can-i` command, not by application logic).
- Edge-case catalog: Not required; edge cases are covered task-by-task below (empty evidence log,
  unknown verdict id, corrupt JSONL line, SSE client disconnect).
- Provable properties: None.
- Purity boundary map: Not required.
- Verification strategy: unit tests (vitest) for `VerdictStoreService`/`deriveOrbitStatus`; Nest
  testing-module tests for the REST/SSE controllers; a real `kind`-cluster exit gate for all 4
  accept lines (P4.11).

### Phase Dependency Map
- P4.0: depends on nothing new; creates package scaffolds + 2 ADRs every later phase relies on.
- P4.1: depends on P4.0; creates `VerdictStoreService`/`deriveOrbitStatus`, consumed by P4.2-P4.3.
- P4.2: depends on P4.1; creates the REST controllers + `AppModule`/`main.ts`, consumed by P4.3.
- P4.3: depends on P4.2; adds the SSE controller + static UI serving to the same `AppModule`.
- P4.4: depends on nothing new (touches existing `packages/orbit-workloads`); creates the
  `policy?` param P4.5 needs.
- P4.5: depends on P4.4; creates `packages/orchestrator/src/main.ts`, the process P4.10
  containerizes.
- P4.6: depends on P4.2 (needs the REST contract); creates the Vite+React scaffold + orbital view.
- P4.7: depends on P4.6 and P4.3 (needs the SSE contract); creates the verdict-detail screen +
  live-update wiring.
- P4.8: depends on nothing new; creates the Helm chart's RBAC + NetworkPolicy + values.yaml.
- P4.9: depends on P4.8, P4.3, P4.5; creates the Deployment/Service/ConfigMap templates that wire
  P4.5's `main.ts` and P4.3's server into a real chart; runs `helm lint`/`kubeconform` for the
  first time.
- P4.10: depends on P4.5, P4.7, P4.9; builds the container images and in-cluster model stubs the
  exit gate needs.
- P4.11: depends on all prior phases; the real `kind`-cluster proof of all 4 accept lines +
  `progress.md` close-out.

### Phase Plan

#### P4.0 — ADRs + package scaffolds (strategy: mvp_first)
**Objective:** `docs/decisions/0004-nestjs-server-framework.md`, `docs/decisions/
0005-react-vite-ui.md`, and empty-but-wired `packages/server`/`packages/ui` package skeletons
exist and typecheck/lint clean.
**Files:**
- Create: `docs/decisions/0004-nestjs-server-framework.md`
- Create: `docs/decisions/0005-react-vite-ui.md`
- Create: `packages/server/package.json`, `packages/server/tsconfig.json`,
  `packages/server/tsconfig.build.json`, `packages/server/vitest.config.ts`,
  `packages/server/vitest.setup.ts`,
  `packages/server/src/main.ts` (placeholder), `packages/server/.eslintrc` (or reuse root
  `eslint.config.js` pattern — check `packages/core/package.json`'s `"lint": "eslint src"` and
  mirror it; no new eslint config file needed if the root `eslint.config.js` is flat-config and
  already covers `packages/*/src`).
- Create: `packages/ui/package.json`, `packages/ui/tsconfig.json`, `packages/ui/vite.config.ts`,
  `packages/ui/index.html`, `packages/ui/src/main.tsx` (placeholder).
- Modify: `packages/orbit-workloads/README.md`, `packages/orchestrator/README.md`,
  `packages/server/README.md`, `packages/ui/README.md` (replace placeholder text with a one-line
  description, matching the other packages' existing READMEs).

**Step 1: Write ADR 0004** (`docs/decisions/0004-nestjs-server-framework.md`):
```markdown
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
feature; avoiding `tsup` sidesteps an unproven ESM+decorator-metadata bundler interaction. Exact
version pins verified via `npm view @nestjs/core dist-tags` at BUILD time (same verification
pattern as ADR 0003).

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
```

**Step 2: Write ADR 0005** (`docs/decisions/0005-react-vite-ui.md`):
```markdown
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
Exact version pins verified via `npm view react dist-tags` / `npm view vite dist-tags` at BUILD
time (ADR 0003 precedent).

## Rejected alternatives

- **Vue**: not chosen; `plan_v1.md` and `orbital/CLAUDE.md` both already fix React as the v1 UI
  framework, and no phase has surfaced a reason to revisit it.
- **Svelte**: smaller bundle size, but a less common choice for a small internal control-room UI
  with no existing team convention favoring it — rejected in favor of `plan_v1.md`'s fixed choice.
- **Create React App (CRA)**: deprecated by its own maintainers and slower dev-server iteration
  than Vite — rejected; Vite is `plan_v1.md`'s own already-fixed bundler choice.
```

**Step 3: Scaffold `packages/server`** — `package.json`:
```json
{
  "name": "@orbital/server",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/main.js",
  "engines": { "node": ">=22.0.0" },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "start": "node dist/main.js",
    "typecheck": "tsc --noEmit",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@nestjs/common": "^11.0.0",
    "@nestjs/core": "^11.0.0",
    "@nestjs/platform-express": "^11.0.0",
    "@nestjs/serve-static": "^5.0.0",
    "@orbital/core": "workspace:*",
    "reflect-metadata": "^0.2.2",
    "rxjs": "^7.8.1"
  },
  "devDependencies": {
    "@nestjs/testing": "^11.0.0",
    "@types/express": "^5.0.0",
    "supertest": "^7.0.0"
  }
}
```
`packages/server/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "noEmit": true,
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "types": ["node", "vitest/globals"]
  },
  "include": ["src"]
}
```
`packages/server/tsconfig.build.json`:
```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "noEmit": false }
}
```
`packages/server/vitest.config.ts` — same base shape as `packages/orchestrator/vitest.config.ts`
(`globals: true`, `include: ['src/**/*.spec.ts']`, `environment: 'node'`) **plus** a `setupFiles`
entry, which `packages/orchestrator/vitest.config.ts` does not have and must not gain (see gap
note below):
```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['src/**/*.spec.ts'],
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
  },
});
```
`packages/server/vitest.setup.ts` (new file — loads the `reflect-metadata` polyfill before any
spec file imports a decorated class):
```typescript
import 'reflect-metadata';
```
**Gap check — why only `packages/server` needs this:** `packages/server/tsconfig.json` is the
only tsconfig in this repo with `experimentalDecorators`/`emitDecoratorMetadata` set (verified:
`packages/orchestrator/tsconfig.json` and `packages/orbit-workloads/tsconfig.json` have neither
flag, and `grep -rn '@Injectable\|@Controller\|@Sse(' packages/orchestrator/src
packages/orbit-workloads/src` returns no matches — those packages use no decorators at all).
`packages/server/src/main.ts` already runs `import 'reflect-metadata'` first (P4.2 Step 5), which
covers the real bootstrapped process; only the *unit-test* entry points
(`verdict-store.service.spec.ts` P4.1, `verdicts.controller.spec.ts` P4.2,
`events.controller.spec.ts` P4.3) load decorated classes (`@Injectable()`, `@Controller()`,
`@Sse()`) without ever importing `main.ts`, so `vitest.setup.ts` is the only place left for the
polyfill to run before those specs import their decorated classes. Without it, any of those three
spec files throws `TypeError: Reflect.metadata is not a function` the first time a decorator on an
imported class is evaluated.
`packages/server/src/main.ts` (placeholder, replaced in P4.2/P4.3):
```typescript
console.log('placeholder — replaced in P4.2/P4.3');
```

**Step 4: Scaffold `packages/ui`** — `package.json`:
```json
{
  "name": "@orbital/ui",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22.0.0" },
  "scripts": {
    "build": "vite build",
    "dev": "vite",
    "typecheck": "tsc --noEmit",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^5.0.0",
    "vite": "^7.0.0",
    "jsdom": "^25.0.0"
  }
}
```
`packages/ui/vite.config.ts`:
```typescript
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist' },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/events': { target: 'http://localhost:3000', ws: false },
    },
  },
});
```
`packages/ui/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "jsx": "react-jsx",
    "lib": ["ES2022", "DOM"],
    "rootDir": "src",
    "noEmit": true,
    "types": ["vitest/globals"]
  },
  "include": ["src"]
}
```
`packages/ui/index.html`:
```html
<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Orbital</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>
```
`packages/ui/src/main.tsx` (placeholder, replaced in P4.6):
```tsx
document.getElementById('root')!.textContent = 'placeholder — replaced in P4.6';
```

**Step 5: Verify scaffolds build/typecheck clean.**
Run: `pnpm install && pnpm --filter @orbital/server run typecheck && pnpm --filter @orbital/ui run typecheck`
Expected: both exit 0 (placeholders only, no real logic yet).

**Step 6: Commit.**
```bash
git add docs/decisions/0004-nestjs-server-framework.md docs/decisions/0005-react-vite-ui.md \
  packages/server packages/ui pnpm-lock.yaml
git commit -m "feat(phase4): P4.0 — ADRs + server/ui package scaffolds"
```

---

#### P4.1 — `packages/server`: VerdictStoreService + deriveOrbitStatus (strategy: incremental)
**Objective:** an in-process, polling read-cache over `JsonlAuditStore`, exposing `list()`/
`getById()`/`currentOrbitStatus()`/`subscribe()`, unit-tested against a real temp JSONL file.
**Files:**
- Create: `packages/server/src/verdict-store.service.ts`
- Test: `packages/server/src/verdict-store.service.spec.ts`

**Step 1: Write the failing test** (`verdict-store.service.spec.ts`):
```typescript
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonlAuditStore, appendVerdict, type Verdict } from '@orbital/core';
import { VerdictStoreService, deriveOrbitStatus } from './verdict-store.service.js';

function makeVerdict(overrides: Partial<Verdict> & { id: string }): Verdict {
  return {
    severity: 'HIGH', confidence: 0.8, confidenceRationale: 'test',
    status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z',
    title: 'test verdict', whatHappened: 'test',
    timeline: [{ time: '00:00', orbit: 'Workloads', summary: 'test', detail: 'test' }],
    evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 1, costEur: 0.01, steps: [] },
    relatedVerdicts: [],
    ...overrides,
  };
}

describe('deriveOrbitStatus', () => {
  test('returns clear when no verdict is Open/Investigating for the orbit', () => {
    const resolved = makeVerdict({ id: 'VRD-1', status: 'Resolved' });
    expect(deriveOrbitStatus([resolved], 'Workloads')).toEqual({
      orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings',
    });
  });

  test('returns has-finding with the most recent unresolved verdict\'s title', () => {
    const older = makeVerdict({ id: 'VRD-1', status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 'older' });
    const newer = makeVerdict({ id: 'VRD-2', status: 'Investigating', issuedAt: '2026-09-09T01:00:00.000Z', title: 'newer' });
    const result = deriveOrbitStatus([older, newer], 'Workloads');
    expect(result).toEqual({ orbitName: 'Workloads', status: 'has-finding', findingSummary: 'newer' });
  });

  test('ignores verdicts whose timeline never touches the requested orbit', () => {
    const other = makeVerdict({
      id: 'VRD-1', status: 'Open',
      timeline: [{ time: '00:00', orbit: 'Identity', summary: 'test', detail: 'test' }],
    });
    expect(deriveOrbitStatus([other], 'Workloads').status).toBe('clear');
  });
});

describe('VerdictStoreService', () => {
  let auditLogPath: string;
  let store: VerdictStoreService;

  beforeEach(() => {
    auditLogPath = path.join(os.tmpdir(), `orbital-verdict-store-test-${Date.now()}-${Math.random()}.jsonl`);
    store = new VerdictStoreService(auditLogPath, 50);
  });

  afterEach(async () => {
    store.onModuleDestroy();
    fs.rmSync(auditLogPath, { force: true });
    fs.rmSync(`${auditLogPath}.lock`, { force: true });
  });

  test('list() is empty before any verdict is appended', async () => {
    await store.onModuleInit();
    expect(store.list()).toEqual([]);
  });

  test('poll() picks up a verdict appended by a separate JsonlAuditStore instance', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await store.onModuleInit();
    expect(store.list().map((v) => v.id)).toEqual(['VRD-1']);
    expect(store.getById('VRD-1')?.id).toBe('VRD-1');
  });

  test('list() orders newest-first by append order', async () => {
    const writer = new JsonlAuditStore(auditLogPath);
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await appendVerdict(writer, makeVerdict({ id: 'VRD-2' }));
    await store.onModuleInit();
    expect(store.list().map((v) => v.id)).toEqual(['VRD-2', 'VRD-1']);
  });

  test('subscribe() is notified of a verdict appended after startup', async () => {
    await store.onModuleInit();
    const writer = new JsonlAuditStore(auditLogPath);
    const events: string[] = [];
    const unsubscribe = store.subscribe((e) => events.push(e.type));
    await appendVerdict(writer, makeVerdict({ id: 'VRD-1' }));
    await new Promise((r) => setTimeout(r, 150)); // > 1 poll interval (50ms)
    expect(events).toContain('verdict');
    expect(events).toContain('orbit-status');
    unsubscribe();
  });
});
```

**Step 2: Run test to verify it fails.**
Run: `pnpm --filter @orbital/server exec vitest run src/verdict-store.service.spec.ts`
Expected: FAIL with "Cannot find module './verdict-store.service.js'".

**Step 3: Implement** (`verdict-store.service.ts`):
```typescript
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { JsonlAuditStore, parseVerdictFromEntry, type Verdict } from '@orbital/core';

export interface OrbitStatus {
  orbitName: string;
  status: 'has-finding' | 'clear';
  findingSummary: string;
}

export type VerdictStoreEvent =
  | { type: 'verdict'; verdict: Verdict }
  | { type: 'orbit-status'; status: OrbitStatus };

const UNRESOLVED_STATUSES = new Set(['Open', 'Investigating']);

/** Pure — no I/O. Most recent (by issuedAt) unresolved verdict whose `timeline` touches
 *  `orbitName` wins; "no open findings" is the fixed clear-state summary text. */
export function deriveOrbitStatus(verdicts: Verdict[], orbitName: string): OrbitStatus {
  const relevant = verdicts
    .filter((v) => UNRESOLVED_STATUSES.has(v.status) && v.timeline.some((t) => t.orbit === orbitName))
    .sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : a.issuedAt > b.issuedAt ? -1 : 0));
  const latest = relevant[0];
  if (!latest) return { orbitName, status: 'clear', findingSummary: 'no open findings' };
  return { orbitName, status: 'has-finding', findingSummary: latest.title };
}

/**
 * Read-only, polling cache over the SAME JsonlAuditStore file the orchestrator container
 * writes to (Durable Decision 3 — shared emptyDir volume, same Pod). This is exactly the
 * "read-only instance... dashboard-serving gateway" scenario jsonl-store.ts's own doc comment
 * already names as an accepted trade-off; VerdictStoreService never calls append() and never
 * throws on a missing file (matches JsonlAuditStore.read()'s own ENOENT-tolerant contract).
 */
@Injectable()
export class VerdictStoreService implements OnModuleInit, OnModuleDestroy {
  private readonly store: JsonlAuditStore;
  private readonly cache = new Map<string, Verdict>();
  private readonly order: string[] = []; // verdict ids, newest-first
  private lastSeq = 0;
  private pollTimer?: ReturnType<typeof setInterval>;
  private readonly listeners = new Set<(event: VerdictStoreEvent) => void>();

  constructor(
    auditLogPath: string = process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl',
    private readonly pollIntervalMs: number = Number(process.env.ORBITAL_POLL_INTERVAL_MS ?? 2000),
  ) {
    this.store = new JsonlAuditStore(auditLogPath);
  }

  async onModuleInit(): Promise<void> {
    await this.poll();
    this.pollTimer = setInterval(() => {
      this.poll().catch((err) => console.error('[server] VerdictStore poll failed:', err));
    }, this.pollIntervalMs);
  }

  onModuleDestroy(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  private async poll(): Promise<void> {
    let sawNew = false;
    for await (const entry of this.store.read({ fromSeq: this.lastSeq + 1 })) {
      this.lastSeq = entry.seq;
      if (entry.tool !== 'verdict.append') continue;
      let verdict: Verdict;
      try {
        verdict = parseVerdictFromEntry(entry);
      } catch (err) {
        console.error(`[server] skipping unparseable verdict entry seq=${entry.seq}:`, err);
        continue;
      }
      if (!this.cache.has(verdict.id)) this.order.unshift(verdict.id);
      this.cache.set(verdict.id, verdict);
      sawNew = true;
      for (const listener of this.listeners) listener({ type: 'verdict', verdict });
    }
    if (sawNew) {
      const status = deriveOrbitStatus(this.list(), 'Workloads');
      for (const listener of this.listeners) listener({ type: 'orbit-status', status });
    }
  }

  list(): Verdict[] {
    return this.order.map((id) => this.cache.get(id)!);
  }

  getById(id: string): Verdict | undefined {
    return this.cache.get(id);
  }

  currentOrbitStatus(orbitName: string): OrbitStatus {
    return deriveOrbitStatus(this.list(), orbitName);
  }

  subscribe(fn: (event: VerdictStoreEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
```

**Step 4: Run test to verify it passes.**
Run: `pnpm --filter @orbital/server exec vitest run src/verdict-store.service.spec.ts`
Expected: PASS, 6/6 tests.

**Step 5: Commit.**
```bash
git add packages/server/src/verdict-store.service.ts packages/server/src/verdict-store.service.spec.ts
git commit -m "feat(server): P4.1 — VerdictStoreService polling cache + deriveOrbitStatus"
```

---

#### P4.2 — `packages/server`: REST controllers + AppModule + main.ts (strategy: incremental)
**Objective:** `GET /api/verdicts` and `GET /api/verdicts/:id` are live, backed by
`VerdictStoreService`, tested via `@nestjs/testing` + `supertest`.
**Files:**
- Create: `packages/server/src/verdicts/verdicts.controller.ts`
- Test: `packages/server/src/verdicts/verdicts.controller.spec.ts`
- Create: `packages/server/src/app.module.ts`
- Modify: `packages/server/src/main.ts`

**Step 1: Write the failing test** (`verdicts.controller.spec.ts`):
```typescript
import { describe, test, expect, beforeEach } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Verdict } from '@orbital/core';
import { VerdictsController } from './verdicts.controller.js';
import { VerdictStoreService } from '../verdict-store.service.js';

function makeVerdict(id: string): Verdict {
  return {
    id, severity: 'HIGH', confidence: 0.8, confidenceRationale: 'test',
    status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 'test', whatHappened: 'test',
    timeline: [], evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 1, costEur: 0.01, steps: [] },
    relatedVerdicts: [],
  };
}

describe('VerdictsController', () => {
  let app: INestApplication;
  const fakeStore = {
    list: () => [makeVerdict('VRD-2'), makeVerdict('VRD-1')],
    getById: (id: string) => (id === 'VRD-1' ? makeVerdict('VRD-1') : undefined),
  };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VerdictsController],
      providers: [{ provide: VerdictStoreService, useValue: fakeStore }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  test('GET /api/verdicts returns the store\'s list, newest-first', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts');
    expect(res.status).toBe(200);
    expect(res.body.map((v: Verdict) => v.id)).toEqual(['VRD-2', 'VRD-1']);
  });

  test('GET /api/verdicts/:id returns the matching verdict', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts/VRD-1');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('VRD-1');
  });

  test('GET /api/verdicts/:id for an unknown id returns 404 with no verdict data', async () => {
    const res = await request(app.getHttpServer()).get('/api/verdicts/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.id).toBeUndefined();
  });
});
```

**Step 2: Run test to verify it fails.**
Run: `pnpm --filter @orbital/server exec vitest run src/verdicts/verdicts.controller.spec.ts`
Expected: FAIL with "Cannot find module './verdicts.controller.js'".

**Step 3: Implement** (`verdicts.controller.ts`):
```typescript
import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { VerdictStoreService } from '../verdict-store.service.js';

@Controller('api/verdicts')
export class VerdictsController {
  constructor(private readonly store: VerdictStoreService) {}

  @Get()
  list() {
    return this.store.list();
  }

  @Get(':id')
  getOne(@Param('id') id: string) {
    const verdict = this.store.getById(id);
    if (!verdict) throw new NotFoundException(`verdict "${id}" not found`);
    return verdict;
  }
}
```

**Step 4: Run test to verify it passes.**
Run: `pnpm --filter @orbital/server exec vitest run src/verdicts/verdicts.controller.spec.ts`
Expected: PASS, 3/3 tests.

**Step 5: Wire `AppModule` + `main.ts`** (`app.module.ts`):
```typescript
import { Module } from '@nestjs/common';
import { VerdictsController } from './verdicts/verdicts.controller.js';
import { VerdictStoreService } from './verdict-store.service.js';

@Module({
  controllers: [VerdictsController],
  providers: [{ provide: VerdictStoreService, useFactory: () => new VerdictStoreService() }],
})
export class AppModule {}
```
`main.ts`:
```typescript
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`[server] listening on :${port}`);
}

bootstrap();
```

**Step 6: Smoke-test the real bootstrap.**
Run: `pnpm --filter @orbital/server run build && PORT=3999 node packages/server/dist/main.js &
sleep 1 && curl -s http://localhost:3999/api/verdicts; kill %1`
Expected: `[]` (empty array — no evidence log file present yet, `VerdictStoreService` tolerates
this the same way `JsonlAuditStore.read()` does on ENOENT).

**Step 7: Commit.**
```bash
git add packages/server/src/verdicts packages/server/src/app.module.ts packages/server/src/main.ts
git commit -m "feat(server): P4.2 — REST /api/verdicts controllers + AppModule + main.ts"
```

---

#### P4.3 — `packages/server`: SSE `/events` + static UI serving (strategy: incremental)
**Objective:** `GET /events` streams `verdict`/`orbit-status` SSE events; the built UI's static
assets are served from the same app without shadowing `/api`/`/events`.
**Files:**
- Create: `packages/server/src/events/events.controller.ts`
- Test: `packages/server/src/events/events.controller.spec.ts`
- Modify: `packages/server/src/app.module.ts`

**Step 1: Write the failing test** (`events.controller.spec.ts`):
```typescript
import { describe, test, expect } from 'vitest';
import { firstValueFrom, take, toArray } from 'rxjs';
import { EventsController } from './events.controller.js';
import { VerdictStoreService, type VerdictStoreEvent, type OrbitStatus } from '../verdict-store.service.js';

describe('EventsController', () => {
  test('emits the current orbit status immediately, then forwards subscribed events', async () => {
    const initialStatus: OrbitStatus = { orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' };
    let capturedListener: ((e: VerdictStoreEvent) => void) | undefined;
    const fakeStore = {
      currentOrbitStatus: () => initialStatus,
      subscribe: (fn: (e: VerdictStoreEvent) => void) => {
        capturedListener = fn;
        return () => { capturedListener = undefined; };
      },
    } as unknown as VerdictStoreService;

    const controller = new EventsController(fakeStore);
    const stream = controller.stream();
    const resultPromise = firstValueFrom(stream.pipe(take(2), toArray()));

    // Give the Observable's subscribe callback a tick to run (it fires synchronously on
    // subscribe(), but toArray() only starts collecting once firstValueFrom subscribes).
    await new Promise((r) => setTimeout(r, 0));
    capturedListener?.({ type: 'verdict', verdict: { id: 'VRD-1' } as never });

    const [first, second] = await resultPromise;
    expect(first).toEqual({ type: 'orbit-status', data: initialStatus });
    expect(second).toEqual({ type: 'verdict', data: { id: 'VRD-1' } });
  });
});
```

**Step 2: Run test to verify it fails.**
Run: `pnpm --filter @orbital/server exec vitest run src/events/events.controller.spec.ts`
Expected: FAIL with "Cannot find module './events.controller.js'".

**Step 3: Implement** (`events.controller.ts`):
```typescript
import { Controller, Sse } from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import { Observable } from 'rxjs';
import { VerdictStoreService } from '../verdict-store.service.js';

@Controller('events')
export class EventsController {
  constructor(private readonly store: VerdictStoreService) {}

  @Sse()
  stream(): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      subscriber.next({ type: 'orbit-status', data: this.store.currentOrbitStatus('Workloads') });
      const unsubscribe = this.store.subscribe((event) => {
        if (event.type === 'verdict') subscriber.next({ type: 'verdict', data: event.verdict });
        else subscriber.next({ type: 'orbit-status', data: event.status });
      });
      return unsubscribe;
    });
  }
}
```

**Step 4: Run test to verify it passes.**
Run: `pnpm --filter @orbital/server exec vitest run src/events/events.controller.spec.ts`
Expected: PASS, 1/1 test.

**Step 5: Add static UI serving to `AppModule`.**
```typescript
import { Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'node:path';
import { VerdictsController } from './verdicts/verdicts.controller.js';
import { EventsController } from './events/events.controller.js';
import { VerdictStoreService } from './verdict-store.service.js';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: process.env.ORBITAL_UI_DIST_PATH ?? join(process.cwd(), 'ui-dist'),
      exclude: ['/api/{*splat}', '/events'],
    }),
  ],
  controllers: [VerdictsController, EventsController],
  providers: [{ provide: VerdictStoreService, useFactory: () => new VerdictStoreService() }],
})
export class AppModule {}
```
Note: verify the exact Express-5 wildcard-exclude syntax (`/api/{*splat}` vs. the Express-4
`/api/*`) against the installed `@nestjs/serve-static`/Express major at BUILD time — Express 5
changed wildcard route syntax; pin whichever form the installed version's own docs/tests confirm
before trusting this literally (flag in Risks; do not assume without checking at BUILD time).

**Step 6: Run the full server test suite + typecheck.**
Run: `pnpm --filter @orbital/server run typecheck && pnpm --filter @orbital/server run test`
Expected: both exit 0.

**Step 7: Commit.**
```bash
git add packages/server/src/events packages/server/src/app.module.ts
git commit -m "feat(server): P4.3 — SSE /events + static UI serving"
```

---

#### P4.4 — `packages/orbit-workloads`: runtime policy override (strategy: mvp_first)
**Objective:** `createWorkloadsTrustedRegistry()` accepts an optional `PolicyArtifact`, defaulting
to the existing `WORKLOADS_POLICY` — zero behavior change for existing Phase 2/3 callers.
**Files:**
- Modify: `packages/orbit-workloads/src/policy/create-trusted-registry.ts`
- Modify: `packages/orbit-workloads/src/policy/create-trusted-registry.spec.ts` (if it doesn't
  exist yet, create it; check first — Phase 2's plan may have folded this into a different spec
  file).

**Step 1: Write the failing test** (add to whichever spec file already covers
`createWorkloadsTrustedRegistry`, or create `create-trusted-registry.spec.ts` if none exists):
```typescript
import { describe, test, expect } from 'vitest';
import { createWorkloadsTrustedRegistry } from './create-trusted-registry.js';
import { WORKLOADS_POLICY } from './workloads-policy.js';
import type { PolicyArtifact } from '@orbital/core';

describe('createWorkloadsTrustedRegistry — policy override', () => {
  test('defaults to WORKLOADS_POLICY when no override is passed', () => {
    const registry = createWorkloadsTrustedRegistry([]);
    expect(registry).toBeDefined(); // existing behavior unchanged — no override param passed
  });

  test('accepts an explicit PolicyArtifact override without throwing', () => {
    const override: PolicyArtifact = { ...WORKLOADS_POLICY, metadata: { ...WORKLOADS_POLICY.metadata, version: '0.2.0' } };
    const registry = createWorkloadsTrustedRegistry([], override);
    expect(registry).toBeDefined();
  });
});
```

**Step 2: Run test to verify it fails.**
Run: `pnpm --filter @orbital/orbit-workloads exec vitest run src/policy/create-trusted-registry.spec.ts`
Expected: FAIL — TypeScript error, `createWorkloadsTrustedRegistry` does not accept a 2nd argument.

**Step 3: Implement the additive change** (`create-trusted-registry.ts`):
```typescript
import { TrustedToolRegistry, createEvaluator } from '@orbital/core';
import type { ApprovalContext, ApprovalDecision, PolicyArtifact, ToolHandler } from '@orbital/core';
import { WORKLOADS_POLICY } from './workloads-policy.js';
import { evaluateToolCall } from './evaluate-tool-call.js';

function matchedOnFor(ctx: ApprovalContext): string {
  if (ctx.toolName === 'read_pod_logs') {
    const tailLines = (ctx.input as { tailLines?: number })?.tailLines;
    if (typeof tailLines === 'number' && tailLines > 500) return 'tool: read_pod_logs';
  }
  return 'none';
}

function policyFor(evaluator: ReturnType<typeof createEvaluator>, scope: 'tool.call'): (ctx: ApprovalContext) => ApprovalDecision {
  return (ctx) => evaluateToolCall(evaluator, ctx, { scope, matchedOn: matchedOnFor(ctx) });
}

/**
 * `policy` (P4.4 addition): optional runtime override, defaulting to the module's existing
 * hardcoded WORKLOADS_POLICY. This is the bridge plan_v1.md's fixed decision ("Policy is a Helm
 * values.yaml section compiled at startup into a PolicyArtifact") and workloads-policy.ts's own
 * "consumed by Phase 4 Helm values" comment both anticipated. Every Phase 2/3 call site omits
 * the 2nd argument and is unaffected.
 */
export function createWorkloadsTrustedRegistry(handlers: ToolHandler[], policy: PolicyArtifact = WORKLOADS_POLICY): TrustedToolRegistry {
  const evaluator = createEvaluator(policy);
  const policies: Record<string, (ctx: ApprovalContext) => ApprovalDecision> = {};
  for (const h of handlers) policies[h.name] = policyFor(evaluator, 'tool.call');

  return new TrustedToolRegistry(
    handlers,
    { policies, requestApproval: async () => false },
    { kind: 'agent', id: 'workloads-orbit' },
  );
}
```

**Step 4: Run test to verify it passes; re-run the full package suite for regressions.**
Run: `pnpm --filter @orbital/orbit-workloads run test`
Expected: PASS, all specs including the new 2, with 0 regressions in existing Phase 2/3 specs.

**Step 5: Commit.**
```bash
git add packages/orbit-workloads/src/policy/create-trusted-registry.ts packages/orbit-workloads/src/policy/create-trusted-registry.spec.ts
git commit -m "feat(orbit-workloads): P4.4 — additive runtime PolicyArtifact override"
```

---

#### P4.5 — `packages/orchestrator`: `main.ts` CLI entrypoint (strategy: incremental)
**Objective:** a real, long-running process wiring env/`values.yaml`-sourced config into
`createKubeClients`/`createWorkloadsTrustedRegistry`/`createTriageClient`/`createOpenAI`/
`JsonlAuditStore`/`startScheduler`, with the P4.4 policy override actually loaded from a file.
**Files:**
- Create: `packages/orchestrator/src/main.ts`
- Create: `packages/orchestrator/src/load-config.ts`
- Test: `packages/orchestrator/src/load-config.spec.ts`
- Modify: `packages/orchestrator/tsup.config.ts`

**Step 1: Write the failing test** (`load-config.spec.ts`) — the pure, testable part
(everything env-driven and file-driven, isolated from the actual process wiring so it doesn't need
a real cluster to test):
```typescript
import { describe, test, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadPolicyArtifact } from './load-config.js';
import { WORKLOADS_POLICY } from '@orbital/orbit-workloads';

describe('loadPolicyArtifact', () => {
  const tmpFiles: string[] = [];
  afterEach(() => { for (const f of tmpFiles) fs.rmSync(f, { force: true }); });

  test('returns WORKLOADS_POLICY when the path is unset', () => {
    expect(loadPolicyArtifact(undefined)).toEqual(WORKLOADS_POLICY);
  });

  test('returns WORKLOADS_POLICY when the file contains an empty object (unconfigured values.yaml default)', () => {
    const p = path.join(os.tmpdir(), `orbital-policy-${Date.now()}.json`);
    tmpFiles.push(p);
    fs.writeFileSync(p, '{}');
    expect(loadPolicyArtifact(p)).toEqual(WORKLOADS_POLICY);
  });

  test('returns the parsed PolicyArtifact when the file has real content', () => {
    const p = path.join(os.tmpdir(), `orbital-policy-${Date.now()}.json`);
    tmpFiles.push(p);
    const override = { ...WORKLOADS_POLICY, metadata: { ...WORKLOADS_POLICY.metadata, version: '9.9.9' } };
    fs.writeFileSync(p, JSON.stringify(override));
    expect(loadPolicyArtifact(p)?.metadata.version).toBe('9.9.9');
  });

  test('falls back to WORKLOADS_POLICY and logs a warning when the path does not exist', () => {
    expect(loadPolicyArtifact('/does/not/exist.json')).toEqual(WORKLOADS_POLICY);
  });
});
```

**Step 2: Run test to verify it fails.**
Run: `pnpm --filter @orbital/orchestrator exec vitest run src/load-config.spec.ts`
Expected: FAIL — "Cannot find module './load-config.js'".

**Step 3: Implement** (`load-config.ts`):
```typescript
import * as fs from 'node:fs';
import type { PolicyArtifact } from '@orbital/core';
import { WORKLOADS_POLICY } from '@orbital/orbit-workloads';

/** Reads the ConfigMap-mounted, values.yaml-derived policy.json (Durable Decision 5). An
 *  unset path, a missing file, or an empty `{}` (the chart's own "unconfigured" default) all
 *  fall back to the existing hardcoded WORKLOADS_POLICY — never throws at startup. */
export function loadPolicyArtifact(policyPath: string | undefined): PolicyArtifact {
  if (!policyPath) return WORKLOADS_POLICY;
  let raw: string;
  try {
    raw = fs.readFileSync(policyPath, 'utf8');
  } catch (err) {
    console.warn(`[orchestrator] policy file "${policyPath}" not readable, falling back to WORKLOADS_POLICY:`, err);
    return WORKLOADS_POLICY;
  }
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (Object.keys(parsed).length === 0) return WORKLOADS_POLICY;
  return parsed as PolicyArtifact;
}
```

**Step 4: Run test to verify it passes.**
Run: `pnpm --filter @orbital/orchestrator exec vitest run src/load-config.spec.ts`
Expected: PASS, 4/4 tests.

**Step 5: Implement `main.ts`** (not unit-tested directly — it is pure wiring exercised end to
end by P4.11's real `kind`-cluster exit gate, same precedent as `scheduler.ts`'s own "thin
wrapper, proven by direct invocation" note):
```typescript
import { createOpenAI } from '@ai-craft/agent-llm';
import { JsonlAuditStore } from '@orbital/core';
import {
  createKubeClients, createTriageClient, createWorkloadsTrustedRegistry,
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import { triggerRun, startScheduler } from './index.js';
import { loadPolicyArtifact } from './load-config.js';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing required env var: ${name}`);
  return value;
}

function buildRegistry() {
  const { core, apps, rbac } = createKubeClients();
  const policy = loadPolicyArtifact(process.env.ORBITAL_POLICY_PATH);
  return createWorkloadsTrustedRegistry(
    [
      createListPodsTool(core), createListDeploymentsTool(apps), createListEventsTool(core),
      createReadPodLogsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
    ],
    policy,
  );
}

async function main(): Promise<void> {
  const namespace = requiredEnv('ORBITAL_WATCH_NAMESPACE');
  const localBaseUrl = requiredEnv('ORBITAL_MODEL_LOCAL_BASE_URL');
  const byoBaseUrl = requiredEnv('ORBITAL_MODEL_BYO_BASE_URL');

  const triageClient = createTriageClient({
    local: createOpenAI({
      apiKey: process.env.ORBITAL_MODEL_LOCAL_API_KEY ?? '', baseUrl: localBaseUrl,
      model: process.env.ORBITAL_MODEL_LOCAL_MODEL ?? 'local-triage', tier: 'routine',
    }),
    emergencyFallback: createOpenAI({
      apiKey: process.env.ORBITAL_MODEL_BYO_API_KEY ?? '', baseUrl: byoBaseUrl,
      model: process.env.ORBITAL_MODEL_BYO_MODEL ?? 'byo-verdict', tier: 'routine',
    }),
    fallback: (process.env.ORBITAL_MODEL_FALLBACK as 'byo' | 'fail' | undefined) ?? 'fail',
  });
  const verdictClient = createOpenAI({
    apiKey: process.env.ORBITAL_MODEL_BYO_API_KEY ?? '', baseUrl: byoBaseUrl,
    model: process.env.ORBITAL_MODEL_BYO_MODEL ?? 'byo-verdict', tier: 'routine',
  });

  const store = new JsonlAuditStore(process.env.ORBITAL_AUDIT_LOG_PATH ?? '/data/evidence.jsonl');
  const slackWebhookUrl = process.env.ORBITAL_SLACK_WEBHOOK_URL;
  const webhookUrl = process.env.ORBITAL_WEBHOOK_URL;

  const runConfig = {
    namespace, registry: buildRegistry(), triageClient, verdictClient, store,
    maxUsdPerRun: process.env.ORBITAL_MAX_USD_PER_RUN ? Number(process.env.ORBITAL_MAX_USD_PER_RUN) : undefined,
    prometheusPort: Number(process.env.ORBITAL_PROMETHEUS_PORT ?? 9090),
    slack: slackWebhookUrl ? { webhookUrl: slackWebhookUrl, uiBaseUrl: process.env.ORBITAL_UI_BASE_URL } : undefined,
    webhook: webhookUrl ? { url: webhookUrl } : undefined,
  };

  const intervalMs = Number(process.env.ORBITAL_SCHEDULE_INTERVAL_MS ?? 60_000);
  console.log(`[orchestrator] starting scheduler: namespace=${namespace} intervalMs=${intervalMs}`);
  startScheduler(intervalMs, runConfig);
  // Fire once immediately so the very first scheduling interval doesn't have to be waited out
  // twice (matches the exit gate's "within one scheduling interval" accept line).
  await triggerRun(runConfig).catch((err) => console.error('[orchestrator] initial run failed:', err));
}

main().catch((err) => {
  console.error('[orchestrator] fatal startup error:', err);
  process.exit(1);
});
```

**Step 6: Add `src/main.ts` as a second tsup entry** (`tsup.config.ts`):
```typescript
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/main.ts'],
  format: ['esm'],
  dts: true,
  clean: true,
});
```

**Step 7: Verify the package still builds/typechecks/tests clean.**
Run: `pnpm --filter @orbital/orchestrator run typecheck && pnpm --filter @orbital/orchestrator run test && pnpm --filter @orbital/orchestrator run build`
Expected: all exit 0; `packages/orchestrator/dist/main.js` exists after build.

**Step 8: Commit.**
```bash
git add packages/orchestrator/src/main.ts packages/orchestrator/src/load-config.ts \
  packages/orchestrator/src/load-config.spec.ts packages/orchestrator/tsup.config.ts
git commit -m "feat(orchestrator): P4.5 — real main.ts process entrypoint + policy-file loader"
```

---

#### P4.6 — `packages/ui`: orbital view screen (strategy: incremental)
**Objective:** a real React app fetching `/api/verdicts`, rendering the single real Workloads
orbit node + verdicts panel per `orbital-view-fields.md`.
**Files:**
- Create: `packages/ui/src/api-client.ts`
- Test: `packages/ui/src/api-client.spec.ts`
- Create: `packages/ui/src/screens/OrbitalView.tsx`
- Create: `packages/ui/src/App.tsx`
- Modify: `packages/ui/src/main.tsx`

**Step 1: Write the failing test** (`api-client.spec.ts`):
```typescript
import { describe, test, expect, vi, afterEach } from 'vitest';
import { fetchVerdicts, fetchVerdictById } from './api-client.js';

describe('api-client', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  test('fetchVerdicts() GETs /api/verdicts and returns the parsed array', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ id: 'VRD-1' }] });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchVerdicts();
    expect(fetchMock).toHaveBeenCalledWith('/api/verdicts');
    expect(result).toEqual([{ id: 'VRD-1' }]);
  });

  test('fetchVerdictById() returns undefined on a 404', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchVerdictById('missing');
    expect(result).toBeUndefined();
  });
});
```

**Step 2: Run test to verify it fails.**
Run: `pnpm --filter @orbital/ui exec vitest run src/api-client.spec.ts`
Expected: FAIL — "Cannot find module './api-client.js'".

**Step 3: Implement** (`api-client.ts`):
```typescript
import type { Verdict } from '@orbital/core';

export async function fetchVerdicts(): Promise<Verdict[]> {
  const res = await fetch('/api/verdicts');
  return res.json();
}

export async function fetchVerdictById(id: string): Promise<Verdict | undefined> {
  const res = await fetch(`/api/verdicts/${id}`);
  if (!res.ok) return undefined;
  return res.json();
}
```
Note: `packages/ui/package.json` needs `@orbital/core` added as a `workspace:*` dependency (type-
only import — verify with `pnpm --filter @orbital/ui run typecheck` that this doesn't pull runtime
code into the browser bundle inappropriately; `Verdict` is a `type`-only import, so `verbatimModuleSyntax`/
tree-shaking should elide it, but confirm via `vite build` output inspection in Step 6).

**Step 4: Run test to verify it passes.**
Run: `pnpm --filter @orbital/ui exec vitest run src/api-client.spec.ts`
Expected: PASS, 2/2 tests. (`packages/ui/vitest.config.ts` needed — create it now, copying only
`packages/server/vitest.config.ts`'s base shape — `globals: true`, `include`, `environment`
(set to `'jsdom'` here for later component tests) — **not** its `setupFiles` entry: that entry
exists solely to load the `reflect-metadata` polyfill ahead of NestJS's decorated classes
(P4.0 Step 3's gap note), and `packages/ui` has no decorators, so it needs no `setupFiles` at
all.)

**Step 5: Build `OrbitalView.tsx`** (single real orbit node, per `orbital-view-fields.md` — core +
one orbit node + verdicts panel; router legend/weekly-report/top-bar chrome per Out Of Scope):
```tsx
import { useEffect, useState } from 'react';
import type { Verdict } from '@orbital/core';
import { fetchVerdicts } from '../api-client.js';

interface OrbitStatus { orbitName: string; status: 'has-finding' | 'clear'; findingSummary: string; }

export function OrbitalView({ onSelectVerdict }: { onSelectVerdict: (id: string) => void }) {
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [orbitStatus, setOrbitStatus] = useState<OrbitStatus>({ orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' });

  useEffect(() => {
    fetchVerdicts().then(setVerdicts).catch((err) => console.error('failed to load verdicts', err));
    const source = new EventSource('/events');
    source.addEventListener('orbit-status', (e) => setOrbitStatus(JSON.parse((e as MessageEvent).data)));
    source.addEventListener('verdict', (e) => {
      const verdict: Verdict = JSON.parse((e as MessageEvent).data);
      setVerdicts((prev) => [verdict, ...prev.filter((v) => v.id !== verdict.id)]);
    });
    return () => source.close();
  }, []);

  return (
    <div className="orbital-view">
      <div className="core">prod cluster</div>
      <div className={`orbit-node orbit-node--${orbitStatus.status}`}>
        <span className="orbit-node__name">Workloads</span>
        <span className="orbit-node__summary">{orbitStatus.findingSummary}</span>
      </div>
      <div className="verdicts-panel">
        {verdicts.map((v, i) => (
          <button key={v.id} className={i === 0 ? 'verdict-card verdict-card--expanded' : 'verdict-card'} onClick={() => onSelectVerdict(v.id)}>
            <span className="verdict-card__severity">{v.severity}</span>
            <span className="verdict-card__title">{v.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
```

**Step 6: Wire `App.tsx` + `main.tsx`.**
```tsx
// App.tsx
import { useState } from 'react';
import { OrbitalView } from './screens/OrbitalView.js';
import { VerdictDetail } from './screens/VerdictDetail.js'; // built in P4.7

export function App() {
  const [selectedId, setSelectedId] = useState<string | undefined>();
  if (selectedId) return <VerdictDetail id={selectedId} onBack={() => setSelectedId(undefined)} />;
  return <OrbitalView onSelectVerdict={setSelectedId} />;
}
```
```tsx
// main.tsx
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

createRoot(document.getElementById('root')!).render(<App />);
```
(`VerdictDetail` does not exist yet — this step's own build will fail typecheck until P4.7 creates
it; sequence Step 6 to run immediately before P4.7 starts, or stub `VerdictDetail` with a
one-line placeholder component in this task and replace it in P4.7, whichever keeps `pnpm
--filter @orbital/ui run typecheck` green at the end of P4.6. Prefer the stub — cheaper, and
matches this plan's "each phase leaves the tree green" rule.)

**Step 7: Verify.**
Run: `pnpm --filter @orbital/ui run typecheck && pnpm --filter @orbital/ui run test`
Expected: both exit 0.

**Step 8: Commit.**
```bash
git add packages/ui/src packages/ui/package.json packages/ui/vitest.config.ts
git commit -m "feat(ui): P4.6 — orbital view screen (single real Workloads orbit) + api-client"
```

---

#### P4.7 — `packages/ui`: verdict-detail screen (strategy: incremental)
**Objective:** replaces P4.6's stub `VerdictDetail` with the real screen per
`verdict-detail-fields.md` (header, timeline, evidence, checked, recommendation, affected asset,
investigation trace, related verdicts).
**Files:**
- Create: `packages/ui/src/screens/VerdictDetail.tsx`
- Test: `packages/ui/src/screens/VerdictDetail.spec.tsx`

**Step 1: Write the failing test** (`VerdictDetail.spec.tsx`) — a smoke-level render test (deep
per-field visual fidelity is a design-review concern, not a unit-test concern; this test proves
the screen renders every top-level field section without throwing, given a full fixture verdict):
```tsx
import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { Verdict } from '@orbital/core';
import { VerdictDetail } from './VerdictDetail.js';

const fixture: Verdict = {
  id: 'VRD-0142', severity: 'HIGH', confidence: 0.86, confidenceRationale: 'test rationale',
  status: 'Open', issuedAt: '2026-09-09T14:06:00.000Z',
  title: 'Possible compromise of pod `payments-api-7d9f` in `prod`', whatHappened: 'test narrative',
  timeline: [{ time: '14:02', orbit: 'Workloads', summary: 'crash loop detected', detail: 'test detail', evidenceRef: 'E1' }],
  evidence: [{ id: 'E1', source: 'Kubernetes audit log', timestamp: '2026-09-09T14:02:11.000Z', rawFields: { verb: 'create' }, rawEventRef: 'k8s://x' }],
  checked: [{ claim: 'Image signature verified.', reason: 'Cosign valid.', reassuring: true }],
  recommendation: { action: 'Isolate the pod.', suggestedManifests: [], blastRadius: 'This pod only.', reversibility: 'reversible' },
  affectedAsset: { pod: 'payments-api-7d9f', namespace: 'prod' },
  investigationTrace: { durationSeconds: 41, costEur: 0.31, steps: [{ tier: 'SLM', description: 'triage' }] },
  relatedVerdicts: [],
};

describe('VerdictDetail', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  test('renders header, timeline, evidence, checked, recommendation, and affected asset', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => fixture }));
    render(<VerdictDetail id="VRD-0142" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/VRD-0142/)).toBeInTheDocument());
    expect(screen.getByText(/crash loop detected/)).toBeInTheDocument();
    expect(screen.getByText(/Kubernetes audit log/)).toBeInTheDocument();
    expect(screen.getByText(/Image signature verified/)).toBeInTheDocument();
    expect(screen.getByText(/Isolate the pod/)).toBeInTheDocument();
    expect(screen.getByText(/payments-api-7d9f/)).toBeInTheDocument();
  });
});
```
Add `@testing-library/react` + `@testing-library/jest-dom` as `packages/ui` devDependencies for
this test (standard React testing pair; not a new architectural dependency needing an ADR — it's
a test tool, same category as `supertest`/`@nestjs/testing` in P4.2, which also needed no ADR).

**Step 2: Run test to verify it fails.**
Run: `pnpm --filter @orbital/ui exec vitest run src/screens/VerdictDetail.spec.tsx`
Expected: FAIL — module not found (or the P4.6 stub renders none of the expected text).

**Step 3: Implement** (`VerdictDetail.tsx`):
```tsx
import { useEffect, useState } from 'react';
import type { Verdict } from '@orbital/core';
import { fetchVerdictById } from '../api-client.js';

export function VerdictDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [verdict, setVerdict] = useState<Verdict | undefined>();

  useEffect(() => {
    fetchVerdictById(id).then(setVerdict).catch((err) => console.error('failed to load verdict', err));
  }, [id]);

  if (!verdict) return <div className="verdict-detail verdict-detail--loading">Loading {id}…</div>;

  return (
    <div className="verdict-detail">
      <button onClick={onBack}>← Back</button>
      <header>
        <span>{verdict.id}</span> <span>{verdict.severity}</span>
        <span>confidence {verdict.confidence}</span>
        <h1>{verdict.title}</h1>
        <p>{verdict.whatHappened}</p>
      </header>
      <section aria-label="timeline">
        {verdict.timeline.map((t, i) => (
          <div key={i}>{t.time} · {t.orbit} · {t.summary}{t.detail ? ` — ${t.detail}` : ''}</div>
        ))}
      </section>
      <section aria-label="evidence">
        {verdict.evidence.map((e) => (
          <div key={e.id}>{e.source} · {e.timestamp}<pre>{JSON.stringify(e.rawFields, null, 2)}</pre></div>
        ))}
      </section>
      <section aria-label="checked">
        {verdict.checked.map((c, i) => (
          <div key={i}>{c.reassuring ? '✓' : '⚠'} {c.claim} — {c.reason}</div>
        ))}
      </section>
      <section aria-label="recommendation">
        <p>{verdict.recommendation.action}</p>
        <p>Blast radius: {verdict.recommendation.blastRadius}</p>
      </section>
      <section aria-label="affected-asset">
        {Object.entries(verdict.affectedAsset).map(([k, v]) => (
          <div key={k}>{k}: {String(v)}</div>
        ))}
      </section>
      <section aria-label="investigation-trace">
        <p>{verdict.investigationTrace.durationSeconds}s · €{verdict.investigationTrace.costEur}</p>
      </section>
      <section aria-label="related">
        {verdict.relatedVerdicts.map((r) => (<div key={r.id}>{r.title} — {r.relation}</div>))}
      </section>
    </div>
  );
}
```

**Step 4: Run test to verify it passes.**
Run: `pnpm --filter @orbital/ui exec vitest run src/screens/VerdictDetail.spec.tsx`
Expected: PASS, 1/1 test.

**Step 5: Remove the P4.6 stub, wire the real component into `App.tsx` (already importing from
the correct path — no change needed if Step 6 of P4.6 already pointed at `./screens/
VerdictDetail.js`).**

**Step 6: Full `packages/ui` verification.**
Run: `pnpm --filter @orbital/ui run typecheck && pnpm --filter @orbital/ui run test && pnpm --filter @orbital/ui run build`
Expected: all exit 0; `packages/ui/dist/` contains the built static assets.

**Step 7: Commit.**
```bash
git add packages/ui/src/screens/VerdictDetail.tsx packages/ui/src/screens/VerdictDetail.spec.tsx packages/ui/package.json
git commit -m "feat(ui): P4.7 — verdict-detail screen"
```

---

#### P4.8 — `charts/orbital`: chart skeleton, RBAC, NetworkPolicy, values.yaml (strategy: mvp_first)
**Objective:** `Chart.yaml`, `values.yaml`, `ServiceAccount`, `Role`+`RoleBinding` (namespaced),
`ClusterRole`+`ClusterRoleBinding` (cluster-scoped), `NetworkPolicy` — no Deployment/Service yet
(P4.9). `helm lint` passes on this partial chart (a chart with no workload templates still lints
if `Chart.yaml`/`values.yaml` are well-formed).
**Files:**
- Create: `charts/orbital/Chart.yaml`
- Create: `charts/orbital/values.yaml`
- Create: `charts/orbital/templates/serviceaccount.yaml`
- Create: `charts/orbital/templates/role.yaml`
- Create: `charts/orbital/templates/rolebinding.yaml`
- Create: `charts/orbital/templates/clusterrole.yaml`
- Create: `charts/orbital/templates/clusterrolebinding.yaml`
- Create: `charts/orbital/templates/networkpolicy.yaml`
- Create: `charts/orbital/templates/_helpers.tpl`
- Create: `charts/orbital/templates/configmap-policy.yaml`

**Step 1: `Chart.yaml`.**
```yaml
apiVersion: v2
name: orbital
description: Read-only AI agents in orbit around one Kubernetes cluster, correlated into verdicts.
version: 0.1.0
appVersion: "0.1.0"
```

**Step 2: `_helpers.tpl`** (name/labels helpers, standard Helm chart convention):
```yaml
{{- define "orbital.fullname" -}}
{{ .Release.Name }}
{{- end -}}

{{- define "orbital.watchNamespace" -}}
{{ .Values.namespace.watch | default .Release.Namespace }}
{{- end -}}

{{- define "orbital.labels" -}}
app.kubernetes.io/name: orbital
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
```

**Step 3: `values.yaml`.**
```yaml
namespace:
  watch: ""  # namespace the workloads orbit reads from; "" = .Release.Namespace

image:
  repository: orbital-orchestrator-server
  tag: "0.1.0"
  pullPolicy: IfNotPresent

orchestrator:
  scheduleIntervalMs: 60000
  maxUsdPerRun: 5
  prometheusPort: 9090

server:
  port: 3000

models:
  local:
    baseUrl: ""
    model: "local-triage"
    apiKey: "stub"
    networkPolicy:
      podSelector: {}
      namespaceSelector: {}
      port: 80
  byo:
    baseUrl: ""
    model: "byo-verdict"
    apiKey: "stub"
    fallback: "fail"
    networkPolicy:
      podSelector: {}
      namespaceSelector: {}
      port: 80

policy: {}

delivery:
  slack:
    webhookUrl: ""
  webhook:
    url: ""

network:
  kubernetesServiceCIDR: "10.96.0.1/32"
  dns:
    namespaceSelector:
      kubernetes.io/metadata.name: kube-system
    podSelector:
      k8s-app: kube-dns
```

**Step 4: `serviceaccount.yaml`.**
```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: orbit-workloads
  namespace: {{ .Release.Namespace }}
  labels: {{- include "orbital.labels" . | nindent 4 }}
```

**Step 5: `role.yaml` + `rolebinding.yaml`** (namespaced, in the WATCHED namespace — may differ
from `.Release.Namespace`, per Codebase Reality Check's cross-namespace finding):
```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: orbit-workloads
  namespace: {{ include "orbital.watchNamespace" . }}
  labels: {{- include "orbital.labels" . | nindent 4 }}
rules:
  - apiGroups: [""]
    resources: ["pods", "events"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["pods/log"]
    verbs: ["get"]
  - apiGroups: ["apps"]
    resources: ["deployments"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["rbac.authorization.k8s.io"]
    resources: ["rolebindings"]
    verbs: ["get", "list", "watch"]
```
```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: orbit-workloads
  namespace: {{ include "orbital.watchNamespace" . }}
  labels: {{- include "orbital.labels" . | nindent 4 }}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: orbit-workloads
subjects:
  - kind: ServiceAccount
    name: orbit-workloads
    namespace: {{ .Release.Namespace }}
```

**Step 6: `clusterrole.yaml` + `clusterrolebinding.yaml`** (`clusterrolebindings` is
cluster-scoped — a namespaced `Role` cannot grant access to it):
```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: {{ .Release.Name }}-orbit-workloads-cluster
  labels: {{- include "orbital.labels" . | nindent 4 }}
rules:
  - apiGroups: ["rbac.authorization.k8s.io"]
    resources: ["clusterrolebindings"]
    verbs: ["get", "list", "watch"]
```
```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: {{ .Release.Name }}-orbit-workloads-cluster
  labels: {{- include "orbital.labels" . | nindent 4 }}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: {{ .Release.Name }}-orbit-workloads-cluster
subjects:
  - kind: ServiceAccount
    name: orbit-workloads
    namespace: {{ .Release.Namespace }}
```

**Step 7: `configmap-policy.yaml`** (compiles `values.yaml`'s `policy` into the file
`load-config.ts` reads):
```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}-policy
  namespace: {{ .Release.Namespace }}
  labels: {{- include "orbital.labels" . | nindent 4 }}
data:
  policy.json: {{ .Values.policy | toJson | quote }}
```

**Step 8: `networkpolicy.yaml`** (egress-only, applied to the combined `orchestrator` pod —
Differences From Agreement #6):
```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ .Release.Name }}-orchestrator-egress
  namespace: {{ .Release.Namespace }}
  labels: {{- include "orbital.labels" . | nindent 4 }}
spec:
  podSelector:
    matchLabels:
      app: orchestrator
  policyTypes: ["Egress"]
  egress:
    - to:
        - namespaceSelector:
            matchLabels: {{ .Values.network.dns.namespaceSelector | toYaml | nindent 14 }}
          podSelector:
            matchLabels: {{ .Values.network.dns.podSelector | toYaml | nindent 14 }}
      ports:
        - { protocol: UDP, port: 53 }
        - { protocol: TCP, port: 53 }
    - to:
        - ipBlock: { cidr: {{ .Values.network.kubernetesServiceCIDR | quote }} }
      ports:
        - { protocol: TCP, port: 443 }
        - { protocol: TCP, port: 6443 }
    {{- if .Values.models.local.networkPolicy.podSelector }}
    - to:
        - namespaceSelector:
            matchLabels: {{ .Values.models.local.networkPolicy.namespaceSelector | toYaml | nindent 14 }}
          podSelector:
            matchLabels: {{ .Values.models.local.networkPolicy.podSelector | toYaml | nindent 14 }}
      ports:
        - { protocol: TCP, port: {{ .Values.models.local.networkPolicy.port }} }
    {{- end }}
    {{- if .Values.models.byo.networkPolicy.podSelector }}
    - to:
        - namespaceSelector:
            matchLabels: {{ .Values.models.byo.networkPolicy.namespaceSelector | toYaml | nindent 14 }}
          podSelector:
            matchLabels: {{ .Values.models.byo.networkPolicy.podSelector | toYaml | nindent 14 }}
      ports:
        - { protocol: TCP, port: {{ .Values.models.byo.networkPolicy.port }} }
    {{- end }}
```

**Step 9: `helm lint` on the partial chart.**
Run: `helm lint charts/orbital`
Expected: `0 chart(s) linted, 0 chart(s) failed` (a chart with only RBAC/NetworkPolicy/ConfigMap
templates and no Deployment is still a structurally valid chart).

**Step 10: Commit.**
```bash
git add charts/orbital/Chart.yaml charts/orbital/values.yaml charts/orbital/templates
git commit -m "feat(helm): P4.8 — chart skeleton, RBAC, NetworkPolicy, values.yaml"
```

---

#### P4.9 — `charts/orbital`: Deployment, Service, `helm lint` + `kubeconform` (strategy: mvp_first)
**Objective:** the combined `orchestrator`+`server` Deployment (Durable Decisions 3-4), a
`Service` exposing `server`, full-chart `helm lint` + `kubeconform` passing.
**Files:**
- Create: `charts/orbital/templates/deployment.yaml`
- Create: `charts/orbital/templates/service.yaml`

**Step 1: `deployment.yaml`.**
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orchestrator
  namespace: {{ .Release.Namespace }}
  labels: {{- include "orbital.labels" . | nindent 4 }}
spec:
  replicas: 1
  selector:
    matchLabels: { app: orchestrator }
  template:
    metadata:
      labels: { app: orchestrator }
    spec:
      serviceAccountName: orbit-workloads
      volumes:
        - { name: evidence-log, emptyDir: {} }
        - { name: policy-config, configMap: { name: "{{ .Release.Name }}-policy" } }
      containers:
        - name: orchestrator
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          command: ["node", "packages/orchestrator/dist/main.js"]
          env:
            - { name: ORBITAL_WATCH_NAMESPACE, value: "{{ include \"orbital.watchNamespace\" . }}" }
            - { name: ORBITAL_MODEL_LOCAL_BASE_URL, value: "{{ .Values.models.local.baseUrl }}" }
            - { name: ORBITAL_MODEL_LOCAL_MODEL, value: "{{ .Values.models.local.model }}" }
            - { name: ORBITAL_MODEL_LOCAL_API_KEY, value: "{{ .Values.models.local.apiKey }}" }
            - { name: ORBITAL_MODEL_BYO_BASE_URL, value: "{{ .Values.models.byo.baseUrl }}" }
            - { name: ORBITAL_MODEL_BYO_MODEL, value: "{{ .Values.models.byo.model }}" }
            - { name: ORBITAL_MODEL_BYO_API_KEY, value: "{{ .Values.models.byo.apiKey }}" }
            - { name: ORBITAL_MODEL_FALLBACK, value: "{{ .Values.models.byo.fallback }}" }
            - { name: ORBITAL_SCHEDULE_INTERVAL_MS, value: "{{ .Values.orchestrator.scheduleIntervalMs }}" }
            - { name: ORBITAL_MAX_USD_PER_RUN, value: "{{ .Values.orchestrator.maxUsdPerRun }}" }
            - { name: ORBITAL_PROMETHEUS_PORT, value: "{{ .Values.orchestrator.prometheusPort }}" }
            - { name: ORBITAL_AUDIT_LOG_PATH, value: "/data/evidence.jsonl" }
            - { name: ORBITAL_POLICY_PATH, value: "/etc/orbital/policy.json" }
            {{- if .Values.delivery.slack.webhookUrl }}
            - { name: ORBITAL_SLACK_WEBHOOK_URL, value: "{{ .Values.delivery.slack.webhookUrl }}" }
            {{- end }}
            {{- if .Values.delivery.webhook.url }}
            - { name: ORBITAL_WEBHOOK_URL, value: "{{ .Values.delivery.webhook.url }}" }
            {{- end }}
          volumeMounts:
            - { name: evidence-log, mountPath: /data }
            - { name: policy-config, mountPath: /etc/orbital }
        - name: server
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          command: ["node", "packages/server/dist/main.js"]
          env:
            - { name: PORT, value: "{{ .Values.server.port }}" }
            - { name: ORBITAL_AUDIT_LOG_PATH, value: "/data/evidence.jsonl" }
            - { name: ORBITAL_UI_DIST_PATH, value: "/repo/packages/ui/dist" }
          ports:
            - { containerPort: {{ .Values.server.port }} }
          volumeMounts:
            - { name: evidence-log, mountPath: /data, readOnly: true }
```
Note: both containers mount the same `evidence-log` `emptyDir` (writer `orchestrator` gets
read-write, reader `server` gets `readOnly: true`); only the `orchestrator` container mounts
`policy-config`, since only `main.ts`'s `loadPolicyArtifact()` reads it. Both volumes are declared
once, at `spec.template.spec.volumes` (pod level), consumed by name from each container's own
`volumeMounts` — this is the single, valid list (no duplicate top-level key).

**Step 2: `service.yaml`.**
```yaml
apiVersion: v1
kind: Service
metadata:
  name: orbital-server
  namespace: {{ .Release.Namespace }}
  labels: {{- include "orbital.labels" . | nindent 4 }}
spec:
  selector: { app: orchestrator }
  ports:
    - { port: 80, targetPort: {{ .Values.server.port }} }
```

**Step 3: Render and eyeball the full chart before linting** (catches any templating mistake —
e.g. a malformed `{{ include ... }}` or a missing `--set` override — before spending a
`kubeconform` cycle on it).
Note: P4.8's REM-FIX (commit `c3d8e2d`) added `fail`-guards to `networkpolicy.yaml` — whenever
`models.{local,byo}.baseUrl` is set, the matching `models.{local,byo}.networkPolicy.podSelector`
AND `networkPolicy.namespaceSelector` must also be set (podSelector alone renders but leaves
namespaceSelector empty, which is a "match all namespaces" foot-gun, not "unset" — so the guard
requires both explicitly), or the template render fails fast. The `--set` list below satisfies
both guards for both models.
Run:
```bash
helm template orbital charts/orbital \
  --set models.local.baseUrl=http://x \
  --set models.local.networkPolicy.podSelector.app=local-model \
  --set models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default \
  --set models.byo.baseUrl=http://y \
  --set models.byo.networkPolicy.podSelector.app=byo-model \
  --set models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default
```
Expected: valid, single-document-per-resource YAML; exactly one `volumes:` list per Deployment
pod spec containing both `evidence-log` and `policy-config` entries.

**Step 4: `helm lint`.**
Run:
```bash
helm lint charts/orbital \
  --set models.local.baseUrl=http://x \
  --set models.local.networkPolicy.podSelector.app=local-model \
  --set models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default \
  --set models.byo.baseUrl=http://y \
  --set models.byo.networkPolicy.podSelector.app=byo-model \
  --set models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default
```
Expected: `0 chart(s) linted, 0 chart(s) failed`.

**Step 5: `kubeconform`.**
Run:
```bash
helm template orbital charts/orbital \
  --set models.local.baseUrl=http://x \
  --set models.local.networkPolicy.podSelector.app=local-model \
  --set models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default \
  --set models.byo.baseUrl=http://y \
  --set models.byo.networkPolicy.podSelector.app=byo-model \
  --set models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default \
  | kubeconform -strict -summary
```
Expected: `Summary: X resources found ... 0 invalid, 0 errors`.

**Step 6: Commit.**
```bash
git add charts/orbital/templates/deployment.yaml charts/orbital/templates/service.yaml
git commit -m "feat(helm): P4.9 — orchestrator+server Deployment, Service; helm lint + kubeconform green"
```

---

#### P4.10 — Dockerfiles + in-cluster model-endpoint stubs (strategy: parallel_team)
**Objective:** a real, buildable container image running both `packages/orchestrator/dist/
main.js` and `packages/server/dist/main.js` (per-container `command` override selects which),
plus new in-cluster stub Deployments realizing `models.local`/`models.byo` for the exit gate.
**Files:**
- Create: `Dockerfile` (repo root — builds the shared orchestrator+server runtime image)
- Create: `.dockerignore` (repo root)
- Create: `evals/src/stub-servers/serve.ts`
- Modify: `evals/src/stub-servers/local-triage-stub.ts` (additive `port` option)
- Modify: `evals/src/stub-servers/byo-verdict-stub.ts` (additive `port` option)
- Modify: `evals/tsup.config.ts`
- Create: `evals/Dockerfile`
- Create: `evals/src/incidents/model-stubs.yaml`

**Step 1: Additive `port` option on both stub servers** (`local-triage-stub.ts`, mirrored in
`byo-verdict-stub.ts`):
```typescript
export function startLocalTriageStub(
  responses: Record<string, TriageFinding>,
  opts: { port?: number } = {},
): Promise<StubServerHandle> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => { /* unchanged handler body */ });
    server.listen(opts.port ?? 0, () => {
      const address = server.address();
      /* unchanged url-construction logic */
    });
  });
}
```
(Existing call sites in `evals/src/exit-gate*.integration.spec.ts` pass no 2nd argument — default
`{}` keeps `opts.port ?? 0` identical to today's hardcoded `0`, zero behavior change.)

**Step 2: Run the existing stub-server specs to confirm no regression.**
Run: `pnpm --filter evals exec vitest run src/stub-servers/local-triage-stub.spec.ts src/stub-servers/byo-verdict-stub.spec.ts`
Expected: PASS, 0 regressions.

**Step 3: `serve.ts`** (the container entrypoint):
```typescript
import { startLocalTriageStub } from './local-triage-stub.js';
import { startByoVerdictStub } from './byo-verdict-stub.js';
import { LOCAL_TRIAGE_STUB_RESPONSES, BYO_VERDICT_STUB_RESPONSES } from '../fixtures/stub-responses.js';

const kind = process.env.STUB_KIND;
const port = Number(process.env.PORT ?? 80);

async function main(): Promise<void> {
  if (kind === 'local') {
    await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES, { port });
  } else if (kind === 'byo') {
    await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES, { port });
  } else {
    throw new Error(`STUB_KIND must be "local" or "byo", got: ${kind}`);
  }
  console.log(`[stub-server] ${kind} stub listening on :${port}`);
}

main().catch((err) => { console.error('[stub-server] fatal:', err); process.exit(1); });
```
Add `src/stub-servers/serve.ts` to `evals/tsup.config.ts`'s `entry` array (same pattern as
P4.5 Step 6).

**Step 4: `evals/Dockerfile`** (test-only image; never shipped as a real orbital release
artifact — clearly scoped to the exit gate):
```dockerfile
FROM node:22-alpine AS build
WORKDIR /repo
COPY . .
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate
RUN pnpm install --frozen-lockfile
RUN pnpm --filter evals... run build

FROM node:22-alpine
WORKDIR /repo
COPY --from=build /repo /repo
ENV NODE_ENV=production
EXPOSE 80
CMD ["node", "evals/dist/stub-servers/serve.js"]
```

**Step 5: Repo-root `Dockerfile`** (real orchestrator+server runtime image):
```dockerfile
FROM node:22-alpine AS build
WORKDIR /repo
COPY . .
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @orbital/orchestrator... --filter @orbital/server... --filter @orbital/ui... run build

FROM node:22-alpine
WORKDIR /repo
COPY --from=build /repo /repo
ENV NODE_ENV=production
CMD ["node", "packages/orchestrator/dist/main.js"]
```
(Both `orchestrator` and `server` containers in `deployment.yaml` reference this SAME image —
`server`'s container `command` override (`["node", "packages/server/dist/main.js"]`, already set
in P4.9) selects the other process. This is a single, shared image for both roles — simplest v1
choice, at the cost of image size/attack-surface not being minimized per-role; flagged as a
Risk, not fixed this phase.)

**Step 6: `.dockerignore`** (repo root):
```
node_modules
**/dist
**/node_modules
.git
.craftflow
```

**Step 7: `evals/src/incidents/model-stubs.yaml`** (new — Deployments+Services for the 2 model
endpoints, in the SAME `orbital-evals` namespace as the planted incidents, matching the
`values.yaml` defaults `models.local.networkPolicy`/`models.byo.networkPolicy` will target):
```yaml
apiVersion: apps/v1
kind: Deployment
metadata: { name: local-triage-stub, namespace: orbital-evals }
spec:
  replicas: 1
  selector: { matchLabels: { app: local-triage-stub } }
  template:
    metadata: { labels: { app: local-triage-stub } }
    spec:
      containers:
        - name: stub
          image: orbital-evals-stub:0.1.0
          env: [{ name: STUB_KIND, value: "local" }, { name: PORT, value: "80" }]
          ports: [{ containerPort: 80 }]
---
apiVersion: v1
kind: Service
metadata: { name: local-triage-stub, namespace: orbital-evals }
spec:
  selector: { app: local-triage-stub }
  ports: [{ port: 80, targetPort: 80 }]
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: byo-verdict-stub, namespace: orbital-evals }
spec:
  replicas: 1
  selector: { matchLabels: { app: byo-verdict-stub } }
  template:
    metadata: { labels: { app: byo-verdict-stub } }
    spec:
      containers:
        - name: stub
          image: orbital-evals-stub:0.1.0
          env: [{ name: STUB_KIND, value: "byo" }, { name: PORT, value: "80" }]
          ports: [{ containerPort: 80 }]
---
apiVersion: v1
kind: Service
metadata: { name: byo-verdict-stub, namespace: orbital-evals }
spec:
  selector: { app: byo-verdict-stub }
  ports: [{ port: 80, targetPort: 80 }]
```

**Step 8: Build both images locally and confirm they run (host-level smoke test, no cluster
yet).**
Run: `docker build -t orbital-orchestrator-server:0.1.0 -f Dockerfile . && docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile .`
Expected: both builds exit 0.

**Step 9: Commit.**
```bash
git add Dockerfile .dockerignore evals/Dockerfile evals/src/stub-servers/serve.ts \
  evals/src/stub-servers/local-triage-stub.ts evals/src/stub-servers/byo-verdict-stub.ts \
  evals/tsup.config.ts evals/src/incidents/model-stubs.yaml
git commit -m "feat(infra): P4.10 — Dockerfiles + in-cluster model-endpoint stub Deployments"
```

---

#### P4.11 — Real `kind`-cluster exit gate: all 4 accept lines (strategy: mvp_first)
**Objective:** prove, with real reproducible commands, every one of `plan_v1.md`'s Phase 4
accept lines.
**Files:**
- Create: `evals/scripts/phase4-exit-gate.sh`
- Create: `evals/src/exit-gate-phase4.integration.spec.ts`
- Modify: `evals/vitest.integration.config.ts` / default `vitest.config.ts` exclude (same
  both-files rule as Phase 3's own documented gotcha — add the new spec's glob to both).
- Modify: `progress.md`

**Step 1: `evals/scripts/phase4-exit-gate.sh`** (cluster setup, imperative — Helm/Docker/kubectl
orchestration is more natural in shell than in a vitest `beforeAll`, matching this plan's own
Alternatives reasoning):
```bash
#!/usr/bin/env bash
set -euo pipefail

kind get clusters | grep -q '^orbital$' || kind create cluster --name orbital
# `kind create cluster` already merges this cluster's kubeconfig into the default
# ~/.kube/config and sets it as current-context (same as Phase 2/3's own exit gates, which
# never set KUBECONFIG explicitly either) — no separate `kind get kubeconfig-path` step
# needed (that subcommand doesn't exist in modern `kind` releases).
kubectl config use-context kind-orbital

docker build -t orbital-orchestrator-server:0.1.0 -f Dockerfile .
docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile .
kind load docker-image orbital-orchestrator-server:0.1.0 --name orbital
kind load docker-image orbital-evals-stub:0.1.0 --name orbital

kubectl apply -f evals/src/fixtures/namespace.yaml
kubectl apply -f evals/src/incidents/
kubectl apply -f evals/src/incidents/model-stubs.yaml
kubectl wait --for=condition=Available deployment/local-triage-stub -n orbital-evals --timeout=60s
kubectl wait --for=condition=Available deployment/byo-verdict-stub -n orbital-evals --timeout=60s

kubectl create namespace orbital --dry-run=client -o yaml | kubectl apply -f -

# A generated values file (not inline --set) avoids Helm's dotted-map-key escaping rules
# entirely (namespaceSelector's own key, "kubernetes.io/metadata.name", itself contains a
# literal dot, which --set would otherwise need fragile backslash-escaping for).
cat > /tmp/orbital-exit-gate-values.yaml <<'EOF'
namespace:
  watch: orbital-evals
orchestrator:
  scheduleIntervalMs: 15000
models:
  local:
    baseUrl: http://local-triage-stub.orbital-evals.svc.cluster.local
    networkPolicy:
      podSelector: { app: local-triage-stub }
      namespaceSelector: { kubernetes.io/metadata.name: orbital-evals }
  byo:
    baseUrl: http://byo-verdict-stub.orbital-evals.svc.cluster.local
    networkPolicy:
      podSelector: { app: byo-verdict-stub }
      namespaceSelector: { kubernetes.io/metadata.name: orbital-evals }
EOF
helm upgrade --install orbital charts/orbital -n orbital -f /tmp/orbital-exit-gate-values.yaml

kubectl wait --for=condition=Available deployment/orchestrator -n orbital --timeout=120s
```

**Step 2: `evals/src/exit-gate-phase4.integration.spec.ts`** (assumes Step 1's script already
ran; asserts each accept line independently):
```typescript
import { describe, test, expect, beforeAll } from 'vitest';
import { execSync } from 'node:child_process';

const NAMESPACE = 'orbital';
// Matches Step 1's generated values file (`namespace.watch: orbital-evals`), i.e. the
// namespace `{{ include "orbital.watchNamespace" . }}` actually resolves to for this exit
// gate — the namespace the RBAC Role (P4.8 Step 5) is bound in, NOT the release namespace
// (`orbital`) `kubectl auth can-i` defaults to when no `-n` is given.
const WATCH_NAMESPACE = 'orbital-evals';
const SCHEDULE_INTERVAL_MS = 15_000;

function portForwardServer(): { url: string; stop: () => void } {
  // Assumes a single `orbital-server` Service (P4.9); a fixed local port keeps this
  // reproducible across runs on a machine with the port free.
  const proc = execSync(
    `kubectl port-forward -n ${NAMESPACE} svc/orbital-server 18080:80 >/tmp/orbital-pf.log 2>&1 & echo $!`,
  );
  return { url: 'http://localhost:18080', stop: () => execSync(`kill ${proc.toString().trim()} || true`) };
}

describe('Phase 4 exit gate — real kind cluster', () => {
  test('accept line 1+2: helm install brings up the stack and the UI-facing API shows a planted incident\'s verdict within one scheduling interval', async () => {
    const pf = portForwardServer();
    try {
      await new Promise((r) => setTimeout(r, 2000)); // let the port-forward establish
      const deadline = Date.now() + SCHEDULE_INTERVAL_MS + 30_000; // interval + margin
      let found = false;
      while (Date.now() < deadline && !found) {
        const res = await fetch(`${pf.url}/api/verdicts`);
        const verdicts = await res.json();
        found = verdicts.some((v: { title: string }) => v.title.toLowerCase().includes('crash'));
        if (!found) await new Promise((r) => setTimeout(r, 3000));
      }
      expect(found).toBe(true);
    } finally {
      pf.stop();
    }
  }, 90_000);

  test('accept line 3: helm lint and a kubeconform check pass', () => {
    const lintOut = execSync(
      'helm lint charts/orbital --set models.local.baseUrl=http://x --set models.byo.baseUrl=http://y',
    ).toString();
    expect(lintOut).toContain('0 chart(s) failed');

    const templateOut = execSync(
      'helm template orbital charts/orbital --set models.local.baseUrl=http://x --set models.byo.baseUrl=http://y',
    ).toString();
    execSync('kubeconform -strict -summary', { input: templateOut });
  });

  test('accept line 4: RBAC shows no write verbs for the orbit-workloads ServiceAccount', () => {
    // `-n ${WATCH_NAMESPACE}` is required: the namespaced Role (P4.8 Step 5) is bound in the
    // namespace the orbit watches (`orbital-evals` for this exit gate), not `kubectl`'s
    // current-context default namespace. Without `-n`, this only reports cluster-scoped grants
    // plus whatever the caller's default namespace happens to be — it would "pass" showing no
    // write verbs even if a write verb were mistakenly added to the real namespaced Role,
    // because it wouldn't actually be checking that Role. See the literal `plan_v1.md` accept
    // line's own command (no `-n`) documented as a narrower check under Risks And Mitigations.
    const out = execSync(
      `kubectl auth can-i --list --as=system:serviceaccount:${NAMESPACE}:orbit-workloads -n ${WATCH_NAMESPACE}`,
    ).toString();
    const writeVerbs = ['create', 'update', 'patch', 'delete', 'deletecollection'];
    const lines = out.split('\n').filter((l) => l.trim() && !l.startsWith('Resources'));
    for (const line of lines) {
      for (const verb of writeVerbs) {
        expect(line.includes(verb)).toBe(false);
      }
    }
  });
});
```

**Step 3: Run the setup script, then the exit gate.**
Run: `bash evals/scripts/phase4-exit-gate.sh && pnpm --filter evals exec vitest run --config vitest.integration.config.ts src/exit-gate-phase4.integration.spec.ts`
Expected: all 3 tests PASS (accept lines 1+2 combined in test 1, 3 in test 2, 4 in test 3).

**Step 4: Add the new spec to both vitest configs' include/exclude** (Phase 3's own documented
gotcha — do both, or the new integration spec silently runs in default `pnpm test`):
- `evals/vitest.integration.config.ts`: its `include` is a hardcoded 2-entry array today
  (`src/exit-gate.integration.spec.ts`, `src/exit-gate-phase3.integration.spec.ts`) — **not** a
  glob of any kind. A file-path argument passed to `vitest run` (as Step 3's command does) only
  narrows the already-`include`-resolved set; it cannot add a file `include` doesn't already
  list. Explicitly add `'src/exit-gate-phase4.integration.spec.ts'` as a new third entry:
  ```typescript
  include: [
    'src/exit-gate.integration.spec.ts',
    'src/exit-gate-phase3.integration.spec.ts',
    'src/exit-gate-phase4.integration.spec.ts',
  ],
  ```
  Without this edit, Step 3's `vitest run --config vitest.integration.config.ts
  src/exit-gate-phase4.integration.spec.ts` discovers zero tests and silently reports 0/0 passed
  — the one spec meant to prove all 4 Phase-4 accept lines against a real `kind` cluster would
  never actually run.
- `evals/vitest.config.ts` (default): its `exclude` is `['**/node_modules/**',
  'src/*.integration.spec.ts']` — a single-star glob that already matches any flat
  `src/*.integration.spec.ts` file, including the new `src/exit-gate-phase4.integration.spec.ts`.
  No edit needed here; just confirm this by inspection (do not assume — re-read the file).

**Step 5: Full workspace verification.**
Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm audit --audit-level=high`
Expected: all exit 0, 0 regressions in any Phase 0-3 spec.

**Step 6: `progress.md` close-out** — append (newest on top) an entry recording: all 4 accept
lines' verified commands + output, full-workspace test count, `pnpm audit` result, any
remediation cycles.

**Step 7: Commit.**
```bash
git add evals/scripts/phase4-exit-gate.sh evals/src/exit-gate-phase4.integration.spec.ts \
  evals/vitest.integration.config.ts evals/vitest.config.ts progress.md
git commit -m "test(evals): P4.11 — real kind-cluster exit gate, all 4 Phase 4 accept lines; progress.md close-out"
```

---

## Acceptance Checks
- `helm install orbital charts/orbital -n orbital --create-namespace` (or `helm upgrade
  --install`, per P4.11's script) on a `kind` cluster named `orbital` succeeds and
  `kubectl wait --for=condition=Available deployment/orchestrator -n orbital` exits 0.
- `evals/src/exit-gate-phase4.integration.spec.ts` test 1 (accept lines 1+2): PASS — a verdict
  for the planted crash-loop incident appears in `GET /api/verdicts` within one scheduling
  interval + a fixed margin.
- `helm lint charts/orbital` (with required `--set` overrides): `0 chart(s) failed`.
- `helm template orbital charts/orbital | kubeconform -strict -summary`: `0 invalid, 0 errors`.
- `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads`: output contains
  no `create`/`update`/`patch`/`delete`/`deletecollection` verb. This is `plan_v1.md`'s literal
  accept-line text (no `-n`); P4.11's actual exit-gate check additionally runs the same command
  with `-n orbital-evals` so it verifies the real namespaced Role and not just cluster-scoped
  grants — see Risks And Mitigations for why the literal form alone is insufficient.
- `pnpm typecheck && pnpm lint && pnpm test && pnpm audit --audit-level=high`: all exit 0,
  workspace-wide, 0 regressions.

## Risks And Mitigations
| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| Vanilla `NetworkPolicy` cannot match egress by external FQDN — a real (non-`kind`, non-stub) production install pointing `models.byo` at an external HTTPS endpoint cannot have its egress precisely restricted by this chart's `NetworkPolicy` template as written. | 3 | 3 | 9 | Documented explicitly (Differences From Agreement #6, Plan-vs-Code Gaps); the `kind` exit gate's own in-cluster stub topology sidesteps it entirely; a future production hardening pass would need a CNI with FQDN-egress support (e.g. Cilium) or an egress proxy, out of scope for this phase's accept lines. |
| `plan_v1.md`'s literal RBAC accept-line command (`kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads`, no `-n`) only reports cluster-scoped grants plus whatever namespace is the caller's current-context default — it does not check the namespaced `Role` (P4.8 Step 5), which is bound in the watched namespace (`orbital-evals` for this exit gate, `{{ include "orbital.watchNamespace" . }}` generally), not the release namespace. Run without `-n`, it would report no write verbs even if a write verb were mistakenly added to the real namespaced Role. | 2 | 4 | 8 | P4.11 Step 2's actual exit-gate test adds `-n orbital-evals` (`WATCH_NAMESPACE`) to the command so it genuinely checks the namespaced Role; the literal no-`-n` form is kept in Acceptance Checks only as a citation of `plan_v1.md`'s exact accept-line text, not as the gating check. |
| `@nestjs/serve-static`'s Express-5 wildcard-exclude syntax (`/api/{*splat}` vs. Express-4 `/api/*`) is unverified against whatever exact `@nestjs/platform-express`/Express major actually gets pinned at BUILD time. | 2 | 3 | 6 | P4.3 Step 5 flags this explicitly; verify via a real `curl /api/verdicts` + `curl /` smoke test (P4.9/P4.11) before trusting the exclude pattern. |
| Same-pod coupling of `orchestrator`+`server` containers means one container's crash-loop can block the Pod's overall Readiness, taking the UI down even though `server` itself is healthy. | 2 | 2 | 4 | Accepted v1/demo-scale trade-off (Drawbacks); would need per-container readiness probes / split Deployments in a Phase 5 hardening pass if a design partner needs independent availability. |
| `PrometheusExporter`'s per-`triggerRun()`-call HTTP listener leak (pre-existing, Phase 3-deferred) becomes a live concern once Helm runs the scheduler continuously via `startScheduler()`'s `setInterval`. | 3 | 2 | 6 | Explicitly out of scope for this phase's own accept lines (design doc's own call); flagged again here so it isn't lost — a real production install would accumulate one leaked listener per scheduling interval indefinitely. |
| Repo-root `Dockerfile` copies the entire monorepo (including devDependencies and source) into the runtime image — large image size, larger attack surface, no production-grade pruning (`pnpm deploy`). | 2 | 2 | 4 | Accepted v1/demo-scale trade-off (accept lines are about functionality, not image size); flagged as a Phase 5 hardening item. |
| Plaintext `apiKey` values in `values.yaml` (`models.local.apiKey`/`models.byo.apiKey`). | 2 | 3 | 6 | Documented (Out of Scope); a Phase 5 hardening pass should move these to a K8s `Secret` referenced by name, matching this project's own precedent of naming known trade-offs rather than silently fixing them mid-phase. |
| `evals/scripts/phase4-exit-gate.sh`'s `kind load docker-image` step assumes `docker` (not `podman`/`nerdctl`) is the local container runtime `kind` was configured against. | 2 | 2 | 4 | Documented assumption; if the BUILD machine uses a different runtime, swap `docker build`/`kind load docker-image` for the runtime-specific equivalent — same accept-line commands otherwise. |

## Success Criteria
- [ ] `packages/server`, `packages/ui`, `charts/orbital` all exist and pass their own
      typecheck/lint/test.
- [ ] All 4 `plan_v1.md` Phase 4 accept lines proven against a real `kind` cluster with
      independently reproducible commands recorded in `progress.md`.
- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm audit --audit-level=high` green,
      workspace-wide, 0 regressions in Phase 0-3 specs.
- [ ] `docs/decisions/0004-nestjs-server-framework.md` and `docs/decisions/0005-react-vite-ui.md`
      exist and follow the established ADR format.
- [ ] `createWorkloadsTrustedRegistry()`'s Phase 2/3 call sites are unaffected by the P4.4
      additive change (existing specs green, no signature-breaking edit at any old call site).

---

## Relevant Codebase Files

### Patterns to Follow
- `packages/orchestrator/src/scheduler.ts` — "thin wrapper, proven by direct invocation" pattern
  this plan reuses for `main.ts` (not unit-tested directly; proven by the real exit gate).
- `evals/src/exit-gate-phase3.integration.spec.ts` — the exact `triggerRun`/stub-server/
  `kind`-cluster wiring template P4.11 extends to also stand up a real `helm install`.
- `docs/decisions/0003-kubernetes-client.md` — ADR format and the "no already-named-in-plan_v1
  exception" precedent this plan's ADR 0005 follows.
- `packages/core/src/audit-log/jsonl-store.ts` (top-of-file REM-FIX comments) — the exact
  documented trade-off (`server` as a "read-only instance... dashboard-serving gateway") this
  plan's P4.1 relies on without needing any new code in `packages/core`.

### Configuration Files
- `tsconfig.base.json` — extended, never modified, by every package including the new
  `packages/server`/`packages/ui`.
- `pnpm-workspace.yaml` — `packages/*` already covers new packages automatically; no edit needed.
- `.github/workflows/ci.yml` — already runs `pnpm -r run {typecheck,lint,test}` — new packages
  are covered automatically as long as they expose the same 3 scripts (verified in P4.0).

### Related Documentation
- `docs/screens/verdict-detail-fields.md`, `docs/screens/orbital-view-fields.md` — source of
  truth for every API/UI field this plan builds against.
- `docs/plans/2026-09-09-phase-4-server-ui-helm-design.md` — full design spec.
- `progress.md` — Phase 0-3's exact evidentiary entry format to match in P4.11's close-out.
