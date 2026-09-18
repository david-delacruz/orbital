# Apply Recommendations With Human Approval — Execution Plan

> **For Claude:** REQUIRED: follow this plan phase-by-phase using TDD where a phase adds
> testable logic. This is a critical-path, first-write-capability feature — do not skip the
> live-cluster proof in Phase 8.
> **Design:** `docs/plans/2026-09-11-apply-recommendations-design.md` (approved intent contract —
> do not re-open its Approach Chosen / Out of Scope / Questions Resolved sections).

**Goal:** Let a human approve exactly one narrow, reversible remediation (delete the
offending RoleBinding/ClusterRoleBinding a `service-account-cluster-admin` verdict found) from
either the control-room UI or a Slack/webhook flow, with Orbital executing the approved delete
directly against the cluster through a genuinely separate, narrowly-scoped write-capable
identity — the first write action in this project's history.

**Architecture:** Extract `shield`'s zero-dependency `hitl` package into `packages/core/src/hitl/`
(third precedent for this exact pattern — audit-log, policy, tools all live the same way). Add a
new, additive `Verdict.remediationAction` field populated deterministically (never by an LLM) by a
new resolver inside `packages/orbit-workloads`. Add a new `packages/orchestrator/src/remediation/`
subsystem that runs as a **second Kubernetes Deployment/Pod** (`remediation-executor`) with its own
ServiceAccount/Role — this is a hard requirement, not a preference: a Kubernetes Pod can only
auto-mount its own `spec.serviceAccountName`'s token, so a genuinely separate credential/RBAC
identity is only achievable in a second Pod (this exact platform fact is already established in
this repo's own `docs/plans/2026-09-10-network-orbit-plan.md` line 146, from `OPEN-1`'s
resolution). Because that second Pod cannot share the orchestrator's local `emptyDir` evidence
log, it calls back into a new, narrow, NetworkPolicy-scoped internal HTTP endpoint on the existing
orchestrator Pod to append every approval-lifecycle event to the SAME hash-chained log. `server`
is the single externally-reachable front door for both the UI's "Apply" click and a Slack/webhook
human's approval click, proxying both into `remediation-executor` over the cluster network.
**Revised in this pass (fixing a blocking fresh-review finding):** `InMemoryApprovalBroker.request()`
generates its `callbackToken` internally and only ever exposes it via `NotificationSink.notify()` —
it is never returned to the caller of `.request()` (confirmed fresh this pass:
`../shield/packages/hitl/src/broker.ts:36-57`, `types.ts:28-29`). `server` has no session/API-key
auth of any kind today (confirmed: zero auth/guard code anywhere in `packages/server/src`), so "the
UI is authenticated" cannot be the mechanism. Instead, `remediation-executor` wraps its real
`NotificationSink` in a new `CustodyCapturingNotificationSink` decorator that captures a copy of
each request's real token into an in-process `Map<approvalId, token>` (the "custody store"), while
forwarding the unmodified `notify()` call to the real Slack/webhook sink unchanged. A new,
token-free internal endpoint, `POST /apply/:approvalId/resolve {outcome, by}`, lets `server` (the
only Pod the NetworkPolicy allows to reach `remediation-executor` at all) resolve a pending
approval using the custody-held token internally — the raw token itself never transits `server` or
the browser for the UI path. The Slack/webhook path is unchanged: it still receives and must
present the real `callbackToken` as a bearer capability. See "Architecture Decision — UI
approve/reject without Slack/webhook" below for the full security reasoning (token custody, replay,
and what authorizes each click).
**Further revised this session (explicit user directive, closing an advisory finding from a
second, independent fresh-review pass):** that same second review confirmed the token-custody
redesign above is mechanically sound, but flagged that it also genuinely *widens* who can resolve
a pending approval — before this feature, an anonymous network-reachable caller could only ever
*request* an approval (resolving it required separately possessing the real 32-byte
`callbackToken`, delivered only via Slack/webhook); after the custody fix, the same anonymous
caller can now both request AND fully resolve (approve or reject) it, since `server` has no
application-level auth at all. The user was asked to choose between shipping as-is (treating
network-reachability as the accepted, already-existing trust boundary) or adding a lightweight
safeguard first, and explicitly chose to add one — without building full session/API-key auth,
which stays out of scope. The fix: `POST /apply`'s `202` response now also returns a short-lived,
single-use `confirmationCode` — a second secret, independent of the Slack/webhook `callbackToken`,
generated in `remediation-executor` at the same moment as `approvalId` and returned ONLY in that
one original response. The renamed `POST /apply/:approvalId/resolve` endpoint (Durable Decision 9
below) now requires this code in its body; a missing, wrong, or already-consumed code is rejected
before the custody-token/broker layer is ever touched. Possessing the code proves the caller is
the same party that made the original request, closing the "network reachability alone resolves
it" gap without inventing session-based auth. Full reasoning in the new "Architecture Decision —
UI confirmation-code safeguard" section below.

**Tech Stack:** TypeScript, Node 22, pnpm workspaces, vitest, `@kubernetes/client-node`, zod,
plain `node:http` for the two new tiny internal HTTP surfaces (no new HTTP framework dependency).

**Prerequisites:** v1.1 (workloads/network/identity/posture orbits) fully shipped — confirmed via
`.craftflow/state/project/progress.md`. `docs/plans/2026-09-11-apply-recommendations-design.md`
approved. `../shield` reachable read-only at commit `5186f7666df26fb4437b401290150366676e3019`
(the exact commit `packages/hitl` is ported from — already used as this repo's `hitl` provenance
anchor, matching the identical commit already cited by `audit-log/*.ts`'s own header comments).

**Durable Decisions:**
1. `RemediationAction` is a new, additive, optional `Verdict.remediationAction` field
   (`{ type: 'DeleteResource', resourceKind: 'RoleBinding' | 'ClusterRoleBinding', name, namespace? }`),
   never required — every other orbit's existing verdicts keep parsing unchanged.
2. `packages/core/src/hitl/` (not a new top-level package) — matches the 3-for-3 precedent that
   every prior shield/ai-craft extraction (`audit-log/`, `policy/`, `tools/`) lives inside
   `packages/core/src/<name>/`, and nothing about `hitl` needs isolation from `core`'s existing
   dependency graph (zero deps, and `core` is already the natural home for anything every other
   package depends on).
3. Write-capable RBAC identity = a **second Deployment/Pod/ServiceAccount** (`remediation-executor`
   / `orbital-remediation`), never sharing `orbit-workloads`'s ServiceAccount, Role, or process —
   resolved via real K8s-mechanics research (see Codebase Reality Check), not left open.
4. RBAC verbs on the new identity are exactly `get`, `delete` on `rolebindings` (namespaced) and
   `get`, `delete` on `clusterrolebindings` (cluster-scoped) — narrower than the design doc's
   speculative "patch/delete" wording, because the one implemented action is a delete only; no
   `patch` code path exists to justify granting `patch`.
5. `server` is the only externally-reachable HTTP surface for this feature too (matches its
   existing role) — every one of the UI's, and a human's Slack/webhook, approval actions flow
   through `server`, which proxies into `remediation-executor`'s internal-only API. Slack's own
   real interactive Block Kit callbacks (requiring a public endpoint Slack's servers reach
   directly) are explicitly **not** used — this project's existing Slack integration
   (`packages/orchestrator/src/delivery/slack.ts`) is a plain text incoming-webhook with no
   interactivity infrastructure, and there is no public Ingress in this chart yet
   (`charts/orbital/templates/` has no `ingress.yaml`). The Slack/webhook approval surface
   mirrors that existing lightweight pattern: a rendered Slack text message with a link back to
   `server`'s existing reachable surface (however the operator exposes it — port-forward or a
   future Ingress), not real Slack buttons.
   **Revised wording (this pass) — resolving a conflict with the design doc's Success Criteria
   language:** the UI path and the Slack/webhook path are **interchangeable alternates for
   resolving one pending approval, not a sequential hand-off** — `InMemoryApprovalBroker.respond()`
   is single-resolution (`pending.delete(id)` on first success), so whichever surface a human acts
   on first genuinely resolves it and the other becomes a no-op `409`. What differs between them is
   **not** the proxy path (both go through `server` → `remediation-executor`) but the
   **authorization mechanism each uses to prove the click is legitimate** — see Durable Decision 7.
6. `appendApprovalEvent()`'s store parameter is `AuditAppender` (`{ append(input): Promise<AuditEntry> }`),
   a new minimal structural interface defined in `packages/core/src/hitl/approval-log.ts` — not a
   change to `audit-log/types.ts`'s `AuditStore` interface (that file stays untouched, matching
   this project's existing `verdict-log.ts` precedent of never modifying `audit-log/*.ts`).
7. **Token custody (new this pass, fixes a blocking fresh-review finding):** the UI never receives,
   stores, or transmits the real `callbackToken`. `remediation-executor` captures it server-side, in
   its own process memory, at the moment `InMemoryApprovalBroker.request()` calls
   `NotificationSink.notify()` (the only place the token is ever exposed —
   `../shield/packages/hitl/src/broker.ts:36-57`), via a new decorator,
   `CustodyCapturingNotificationSink` (`packages/orchestrator/src/remediation/custody-store.ts`).
   A new internal endpoint, `POST /apply/:approvalId/resolve {outcome, by}` (no token in the
   request), lets `server` resolve a pending approval on a UI human's behalf using the
   custody-held token internally. The Slack/webhook path is completely unchanged — it still
   receives the real token and must present it back to `POST /approvals/:id/respond`. Both paths
   ultimately call the SAME `InMemoryApprovalBroker.respond()`. Full reasoning (why this doesn't
   just move the problem, what authorizes a UI click vs. a Slack click, replay handling) is in the
   new "Architecture Decision — UI approve/reject without Slack/webhook" section below.
8. **Audit visibility of which surface resolved an approval (new this pass, small necessary
   follow-on):** `ApprovalLifecycleEvent` (Phase 2) gains one new optional field,
   `channel?: 'ui' | 'external'`, set by whichever code path calls `appendApprovalEvent()` for the
   `approved`/`rejected`/`timed_out` event types. This is the one small, necessary Phase 2 change
   this redesign forces: without it, the durable evidence log could not distinguish "approved via
   the control-room UI" from "approved via a Slack/webhook link" after the fact — a genuine gap
   given the two paths now have materially different authorization mechanisms (Durable Decision 7).
   Additive/optional — no existing evidence-log consumer or test breaks.
9. **UI confirmation-code safeguard (new this session, explicit user directive — closes an
   advisory finding from a second fresh-review pass, not a blocking one):** `remediation-executor`
   gains a new sibling store, `ConfirmationCodeStore` (same file as `CustodyCapturingNotificationSink`,
   `packages/orchestrator/src/remediation/custody-store.ts`). `handleApplyRequest()` calls
   `confirmationCodes.issue(approvalId)` at the same moment it generates `approvalId` — a fresh,
   independent 32-random-byte secret, separate from the broker's own `callbackToken` — and returns
   it as part of `POST /apply`'s `202 {approvalId, confirmationCode}` response, the ONLY place it
   is ever exposed. The renamed `POST /apply/:approvalId/resolve` endpoint (was `/confirm` — see
   Durable Decision 10 for the rename reasoning) now requires `{outcome, by, confirmationCode}`;
   `confirmationCodes.consumeIfValid(approvalId, provided)` is checked FIRST, before the existing
   custody-token/broker layer, using `crypto.timingSafeEqual` (mirroring the broker's own
   comparison discipline). A missing, wrong, or already-consumed code returns `403
   {error:'invalid_confirmation_code'}` without ever reaching `custodySink.take()` or
   `broker.respond()`. **Deliberate, load-bearing deviation from `CustodyCapturingNotificationSink.take()`'s
   unconditional delete-on-read shape:** `consumeIfValid()` deletes the stored code ONLY on a
   genuine match — a wrong guess does not consume it, so an unauthenticated attacker submitting one
   wrong guess cannot lock the legitimate requester out of their own one real code. This is safe
   without a match-attempt limit because the code has the same entropy as `callbackToken` (32
   random bytes) — brute-forcing it is infeasible within the approval window regardless of retry
   count, the same trust assumption the broker's own token already relies on with no rate-limiting
   anywhere in this codebase. This does not add session-based auth (explicitly out of scope, per
   the user's own choice) — it proves only "this caller was the same party that made the original
   `/apply` request," narrowing (not closing) the network-reachability trust boundary `server`
   already operates under everywhere else. Full reasoning, alternatives considered, and the
   UI-state-storage tradeoff are in the new "Architecture Decision — UI confirmation-code
   safeguard" section below.
10. **Route rename to resolve a pre-existing naming collision (new this session, minor
   fresh-review finding):** the existing (unchanged) Slack-path route
   `GET /api/approvals/:id/confirm?token=...` (`server`, human-facing HTML confirmation page) and
   the (pre-this-session) UI-path route `POST /apply/:approvalId/confirm` (`remediation-executor`,
   machine-only internal RPC) both used the word "confirm" for functionally unrelated things —
   different HTTP method, different host process, opposite token semantics (one is a
   human-visible, token-bearing GET; the other was a token-free, machine-only POST, now a
   confirmation-code-bearing machine-only POST). Renamed the `remediation-executor` route to
   `POST /apply/:approvalId/resolve` (not the `server`-side human-facing one): it is the
   lower-risk, non-user-visible surface to rename (no product-facing copy or bookmarked URL
   changes), and "resolve" reads naturally alongside the broker's own `respond()` terminology and
   `server`'s existing `/approvals/:id/respond` route, while leaving "confirm" meaning exactly one
   thing in this codebase: the human-facing Slack/webhook confirmation page.

---

## Codebase Reality Check

**Verified files / surfaces (read fresh this session):**
- `packages/core/src/verdict/recommendation.ts`, `verdict.ts` — `RecommendationSchema` is
  exactly `{action, suggestedManifests, blastRadius, reversibility, reversibilityNote}` as the
  design assumed; `VerdictSchema` has no existing field for a structured action.
- `packages/orbit-workloads/src/investigations/service-account-cluster-admin.ts`,
  `triage-finding-schema.ts`, `find-subject-pod.ts`, `assemble-verdict.ts`, and the real
  `list_role_bindings`/`list_cluster_role_bindings` tool return shapes
  (`{name, namespace?, roleRef:{kind,name}, subjects:[{kind,name,namespace}]}`) — **the exact
  RoleBinding/ClusterRoleBinding NAME is not carried anywhere in today's structured output.**
  `TriageFindingSchema.subject` has no binding-name field; `evidence[0].rawFields` is
  `findSubjectPod()`'s pod-shaped object; the binding's name exists only inside the verdict LLM's
  free-text narrative today. This is a real gap the design doc's own requirement ("constructed
  from the investigation's own already-gathered evidence") requires closing with new deterministic
  code (Phase 3), not a pre-existing field this plan can just "wire up."
- `packages/core/src/audit-log/{types,logger,jsonl-store,evidence}.ts` and
  `packages/core/src/verdict/verdict-log.ts` — confirmed the exact bridging convention
  (`AuditEntryInput`'s fixed `{actor,tool,args,decision,compliance_mapping}` shape; `verdict-log.ts`
  is the ONLY file that bridges a domain object into that shape, and `audit-log/*.ts` itself is
  never modified). `AuditStore.append()` is the only method the new approval-lifecycle bridge
  needs.
- `packages/orchestrator/src/{main,run,orbit-registry,load-config}.ts`,
  `delivery/{slack,webhook}.ts` — confirmed all 4 orbits run in **one Pod, one process, one
  ServiceAccount** (`orbit-workloads`) per `OPEN-1`'s already-resolved Option C; confirmed
  `deliverToSlack()`'s existing plain-text/no-interactivity Slack pattern and its mrkdwn-escaping
  convention (`escapeSlackText()`); confirmed `orchestrator` has zero existing HTTP server beyond
  the Prometheus `/metrics` listener.
- `packages/server/src/{app.module,verdict-store.service,verdicts/verdicts.controller,events/events.controller}.ts` —
  confirmed `server` is strictly read-only today (`VerdictStoreService`'s own `JsonlAuditStore` is
  constructed with `{readOnly: true}`, and the Helm `deployment.yaml` mounts `/data` `readOnly:
  true` into the `server` container) — `server` has **no write path of its own** to reach; any new
  "Apply" endpoint must proxy to a process that CAN write.
- `packages/ui/src/screens/VerdictDetail.tsx` — confirmed the existing, now-stale copy: *"Orbital
  is read-only and does not act on its own. Nothing below is applied until you apply it."* This
  literal sentence anticipated this feature and must be updated (Plan-vs-Code Gaps below).
- `charts/orbital/templates/{deployment,serviceaccount,role,clusterrole,rolebinding,
  clusterrolebinding,service,networkpolicy}.yaml`, `values.yaml` — confirmed: one Deployment
  (`orchestrator`, 2 containers: `orchestrator` RW `/data`, `server` RO `/data`), one
  ServiceAccount (`orbit-workloads`), one Role + one ClusterRole (both `get/list/watch` only, zero
  write verbs anywhere in the chart today), one Service (`orbital-server`, selecting
  `app: orchestrator`, no ingress-restricting NetworkPolicy exists for it), one egress-only
  NetworkPolicy scoped to `podSelector: app: orchestrator`.
- `../shield/packages/hitl/src/{types,broker,webhook-notification-sink,index}.ts` and
  `package.json` — confirmed zero dependencies (`"dependencies": {}`), confirmed
  `InMemoryApprovalBroker.request()` never rejects (always resolves, timeout → `{outcome:
  'reject', timedOut: true}`), confirmed `crypto.timingSafeEqual` token comparison, confirmed
  `WebhookNotificationSink` posts the RAW `ApprovalRequest & {callbackToken}` as JSON (not a
  Slack-shaped payload — a Slack-specific sink is new code, not a reuse of this class as-is).
  Commit `5186f7666df26fb4437b401290150366676e3019` (`git rev-parse HEAD` in `../shield`).
- `docs/decisions/0001-runtime-and-reuse.md`, `0003-kubernetes-client.md` — confirmed the
  extraction-provenance convention and the `@kubernetes/client-node@^2.0.0` decision + its
  object-param calling convention, to extend (not re-litigate) for `packages/orchestrator`'s new
  dependency on the same package.
- `evals/src/incidents/cluster-admin-sa.yaml`, `evals/src/fixtures/cluster-admin-sa.fixture.ts`,
  `evals/src/exit-gate-phase3.integration.spec.ts` — confirmed the real planted fixture is a
  **ClusterRoleBinding** (`suspicious-sa-cluster-admin`, `roleRef.name: cluster-admin`, subject
  `ServiceAccount suspicious-sa` in `orbital-evals`) and the exact live-`kind`-cluster test harness
  pattern this plan's Phase 8 mirrors.
- **(Re-verified this pass, fixing a blocking fresh-review finding.)**
  `../shield/packages/hitl/src/broker.ts:36-57` and `types.ts:28-29` — confirmed
  `InMemoryApprovalBroker.request()` generates `callbackToken` internally
  (`crypto.randomBytes(32).toString('hex')`) and returns only `Promise<ApprovalOutcome>` to its own
  caller; the token is exposed **exclusively** via the `NotificationSink.notify()` callback
  (`this.notifier.notify({...req, callbackToken: token})`). No caller of `.request()` — including
  `remediation-executor`'s own `handleApplyRequest()` — gets the token back through any other path.
  `packages/server/src/{app.module,main,verdict-store.service,health/*,verdicts/*,events/*}.ts` —
  grepped for `auth|Auth|Guard|apiKey` project-wide inside `packages/server/src`: zero hits beyond
  unrelated variable names (`re-entrancy guard` comments). `server` has no session, cookie, or
  API-key auth layer today. This directly contradicts the blocking finding's suggested "session/
  UI-authenticated confirm endpoint" framing taken literally — no such session mechanism exists to
  build on, and inventing one is out of scope for this fix (see Architecture Decision below for how
  this is resolved without inventing new auth infrastructure).

**Existing patterns / constraints confirmed:**
- Every domain→audit-log bridge is its own dedicated module (`verdict-log.ts`'s pattern); never
  edit `audit-log/*.ts` itself.
- Every K8s tool/action never throws past its own boundary — always returns a typed
  `{ok,error}`/`{error:'k8s-api-error',...}` shape (`toolError()`, `dispatchAndParse()`,
  `deliverToSlack`/`deliverToWebhook`'s `DeliveryResult`).
- Deterministic, code-owned resolution against raw tool data (never trusting LLM free text for an
  object's identity) is the established pattern (`findSubjectPod()`); ambiguity is handled
  fail-safe (log + first-match) for read-only evidence, but a write action needs a stricter,
  fail-**closed** version of that same idea (no match → no action, ever).
- One ADR per new dependency; addenda to an existing ADR are the established shape for "same
  dependency, new consuming package" (matches `0001`'s own addenda structure).

**Pressure points / contradictions (where the naive reading of the design resists reality):**
- The design's Architecture section says the new path is "wired into the orchestrator... own
  ServiceAccount... alongside (not replacing) the existing shared ServiceAccount" — read literally
  this could be misread as "same Pod, two ServiceAccounts." That is not possible in Kubernetes for
  a Pod's own auto-mounted token (see Durable Decision 3). The plan resolves this as: same
  **codebase** (`packages/orchestrator`), second **Pod**.
- A genuinely separate Pod cannot share the orchestrator's `emptyDir` evidence log (the exact
  problem `OPEN-1` already hit and rejected for read-only orbits, for the same reason: no RWX PVC
  on vanilla `kind`). Resolved via a narrow, NetworkPolicy-scoped internal HTTP audit-append
  callback (Phase 4/6) instead of a shared volume or a second writer instance (which
  `jsonl-store.ts`'s own single-writer-per-file constraint explicitly forbids).
- `InMemoryApprovalBroker.request()` **blocks in-process** until resolved — it cannot be answered
  by a single, short HTTP request/response cycle from the UI's "Apply" click. Resolved as
  fire-and-forget: `remediation-executor`'s `/apply` endpoint returns `202 {approvalId,
  confirmationCode}` (response shape widened this session — Durable Decision 9) immediately;
  resolution (approve/reject/timeout) and execution happen asynchronously and are
  observed by the UI via the existing SSE `/events` channel, extended to relay
  `remediation.*` audit entries.

---

## Living Spec Reconciliation
None — this project's `CLAUDE.md` declares no `living-spec` Doc Targets overlay.

## Plan-vs-Code Gaps

| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| `TriageFindingSchema.subject` and `evidence[].rawFields` never carry the offending RoleBinding/ClusterRoleBinding's own name | A new deterministic resolver must re-derive it from already-fetched raw tool data | Without this, "deterministic construction from already-gathered evidence" has no field to construct from | Phase 3 adds `findOffendingBinding()` + a new `Verdict.remediationAction` field, populated at investigation time |
| `VerdictDetail.tsx` literally states "Orbital is read-only and does not act on its own" | This sentence becomes false for verdicts carrying a `remediationAction` | A shipped UI would contradict the new capability it just gained | Phase 7 replaces the sentence, conditioned on `remediationAction` presence (exact copy specified in Phase 7) |
| `server`'s `JsonlAuditStore` and its `/data` mount are both read-only | UI/Slack "Apply" needs a write path reachable from `server` | `server` cannot itself execute or record anything | Phase 5/6 make `server` a pure proxy to `remediation-executor`, never touching `/data` for writes |
| `orchestrator`'s evidence log (`/data/evidence.jsonl`) is a Pod-local `emptyDir`, RW only inside that one Pod | `remediation-executor` (a second Pod) must append lifecycle events to the SAME log | Cross-pod volume sharing is unavailable (no RWX PVC on vanilla `kind`, same constraint `OPEN-1` already hit) | Phase 4 adds a narrow, NetworkPolicy-scoped internal HTTP audit-append endpoint on `orchestrator`; `remediation-executor` never writes `/data` directly |
| `packages/orchestrator`/`packages/core` have no `@kubernetes/client-node` dependency today (only `orbit-*` packages do, per ADR 0003) | `remediation-executor`'s delete call needs one | New per-package dependency, even though the library choice itself is already ADR'd | Phase 3 adds `@kubernetes/client-node@^2.0.0` to `packages/orchestrator/package.json`; Phase 3 also adds a short addendum to `docs/decisions/0003-kubernetes-client.md` (same library, new consuming package, no new alternatives to evaluate) |
| `InMemoryApprovalBroker.request()` never returns `callbackToken` to its caller — it is delivered exclusively through `NotificationSink.notify()` (Slack/webhook); `server` has zero auth/session code today | Original Phase 6/7 draft had the UI call `POST /apply` and nothing else, with `respondToApproval(id, token, outcome)` defined in `api-client.ts` but never called from any UI flow, and no Reject action at all | On a fresh install with no Slack/webhook configured (`values.yaml` ships both URLs empty by default), every "Apply" click times out after 15 minutes with **no way for any human, through any surface, to approve it** — directly contradicts the design's Success Criterion that the UI is a real, independent approval surface | This pass adds a `CustodyCapturingNotificationSink` (Phase 4) that captures the token server-side, and a token-free `POST /apply/:approvalId/resolve` internal endpoint (Phase 4) + `POST /api/verdicts/:id/apply/respond` public endpoint (Phase 6) + Approve/Reject UI buttons (Phase 7) that resolve a pending approval without ever needing the raw token in the browser. See Durable Decision 7 and the new Architecture Decision section below |
| **(New this session.)** The token-custody fix above makes `POST /apply/:approvalId/resolve` resolvable by ANY caller who can merely reach `server` over the network (no token, no session, no API key) | A second, independent fresh-review pass verified the custody mechanism itself is sound but flagged that this is a genuine widening of who can single-handedly trigger the project's first destructive cluster-write action — before this feature, resolving required separately possessing the real `callbackToken`; after it, network reachability alone suffices | An anonymous, network-reachable, unauthenticated caller could both request AND fully resolve (approve/reject) the same pending remediation — the user was asked to accept this as-is or add a safeguard, and explicitly chose to add one | This session adds a short-lived, single-use `confirmationCode` (Durable Decision 9), returned only in the original `POST /apply` response and required by the renamed `POST /apply/:approvalId/resolve`. Possessing it proves the caller is the same party that made the original request — narrowing the gap without inventing session-based auth (explicitly out of scope per the user's own choice) |

## Assumption Ledger
- **Proven by code:** `RecommendationSchema`'s exact fields; `TriageFindingSchema.subject`'s exact
  fields (no binding-name field); `list_role_bindings`/`list_cluster_role_bindings`'s exact return
  shapes; `AuditEntry`/`AuditEntryInput`'s exact shape; `JsonlAuditStore`'s single-writer-per-file
  constraint (its own doc comments); `hitl`'s zero dependencies and exact API; one Pod/one
  ServiceAccount/one process for all 4 orbits today; `server`'s read-only posture; no `ingress.yaml`
  in this chart; the real `cluster-admin-sa` fixture is a ClusterRoleBinding case. **(Re-verified/
  added this pass, fixing the blocking finding):** `InMemoryApprovalBroker.request()` never returns
  `callbackToken` to its own caller — it is exposed exclusively via `NotificationSink.notify()`
  (`../shield/packages/hitl/src/broker.ts:36-57`); `packages/server/src` has zero auth/session/
  API-key code today (project-wide grep, this pass); `events.controller.ts`'s real `subscribe()`
  callback chain is exactly `verdict → orbit-status → orchestrator-health → else {
  subscriber.error(...) }` (confirmed by a fresh read this pass, not assumed from the earlier
  draft's description); `escapeSlackText()` exists today as a non-exported function in
  `packages/orchestrator/src/delivery/slack.ts:26` (confirmed reachable to promote/export, not a
  guess). **(Re-verified this session):** `packages/orbit-workloads/src/investigations/assemble-verdict.ts`'s
  real current `assembleAndAppendVerdict()` signature is exactly `(ctx, triage, now, evidence,
  affectedAsset)` — 5 parameters — confirmed by a fresh read this session, correcting Phase 3's
  earlier "5th argument" wording to "6th argument" for the new trailing optional
  `remediationAction` param.
- **Inferred:** Operators currently reach `server` via `kubectl port-forward` or an
  operator-provided Ingress outside this chart (Phase 5's own README hardening work, out of this
  plan's scope, is the natural place to formalize a real Ingress later) — this plan does not add
  one, it only makes the new endpoints reachable the same way `/api/verdicts` already is. This is
  the SAME reachability boundary this pass's UI approve/reject endpoints rely on for authorization
  (Architecture Decision above) — not a new inference, just newly load-bearing for a write-adjacent
  action rather than only reads.
- **Needs user confirmation:** None remaining for BUILD to start — the two items the design doc
  flagged as unresolved (RBAC identity/Deployment shape, `hitl` package location) are resolved
  above with concrete K8s-mechanics and precedent-based reasoning, not left open. See `Open
  Decisions` below (empty) and `Recommended Defaults` (narrow, non-blocking). **This pass adds no
  new item here** — the token-custody mechanism and its authorization model are resolved with
  concrete code-level evidence (broker source, server source), not left as an open question; the
  one genuinely unresolved-by-this-codebase fact (no `server`-level auth) is deliberately placed
  under `Recommended Defaults`/`Findings`/`Risks`, not here, because it is an already-accepted,
  pre-existing condition this fix does not change or need to resolve, not a new confirmation this
  plan is asking for.

## Fresh Review Resolution
- **Accepted findings:**
  1. **(Blocking)** The UI's "Apply" action had no way to actually resolve a pending approval
     without Slack/webhook configured, and no Reject action existed at all — accepted in full.
     Resolved via a new server-side `CustodyCapturingNotificationSink` (Phase 4), a new token-free
     `POST /apply/:approvalId/resolve` internal endpoint (Phase 4) and
     `POST /api/verdicts/:id/apply/respond` public endpoint (Phase 6), and new Approve/Reject
     buttons on `VerdictDetail.tsx` (Phase 7). See Durable Decisions 5/7/8 and the new "Architecture
     Decision — UI approve/reject without Slack/webhook" section.
  2. **(Minor)** Phase 6's `events.controller.ts` change didn't specify where in the
     if/else-if/else chain the new `remediation-status` branch goes — accepted; Phase 6 below now
     explicitly states it must be inserted as an `else if` **before** the final catch-all `else`
     (confirmed via a fresh read of the real file: the existing chain is
     `verdict → orbit-status → orchestrator-health → else { subscriber.error(...) }`; the final
     `else` today treats ANY unmatched event type as a stream-ending error).
  3. **(Minor)** Durable Decision 5's wording and the design's Success Criteria described the
     UI-click/Slack-click relationship with conflicting semantics — accepted; Durable Decision 5 is
     revised above to state explicitly that the two surfaces are interchangeable alternates for
     resolving one pending approval (first-responder-wins), not a sequential hand-off, matching the
     design's own "both surfaces gate the same underlying approval broker" language.
  4. **(Advisory, from a second, independent fresh-review pass — accepted per explicit user
     directive, not a blocking finding of this plan's own mechanics.)** The token-custody redesign
     above is mechanically sound (confirmed: token custody, idempotent `broker.respond()`, correct
     SSE branch placement, genuine Reject affordance — 0 blocking findings), but it genuinely widens
     who can single-handedly resolve a pending approval: before this feature, resolving required
     separately possessing the real `callbackToken`; after it, network reachability to `server`
     alone suffices. The user was asked to ship as-is or add a safeguard, and explicitly chose to
     add one (against the router's own stated recommendation to ship as-is — honored, not
     re-litigated here). Resolved via the new `confirmationCode` mechanism (Durable Decision 9,
     Phase 4/6/7/8 below).
  5. **(Minor.)** Phase 3's "the new 5th argument to `assembleAndAppendVerdict(...)`" undercounted
     the real signature's params — accepted; corrected to "6th argument" (Phase 3, re-verified
     against the real file this session).
  6. **(Minor.)** `GET /api/approvals/:id/confirm?token=...` (Slack path, `server`) and
     `POST /apply/:approvalId/confirm` (UI path, `remediation-executor`) collided on the word
     "confirm" for functionally unrelated routes — accepted; the `remediation-executor` route is
     renamed to `POST /apply/:approvalId/resolve` (Durable Decision 10).
- **Rejected findings:** None.

---

## Open Decisions
None.

## Differences From Agreement
- The design's Architecture section names "patch/delete" verbs for the write RBAC; this plan
  grants only `get`/`delete` (no `patch`) because no patch code path is implemented in this MVP.
- The design's Testing Strategy says "approve it (both via UI simulation and a direct broker call
  standing in for the Slack path)"; this plan's Phase 8 live-cluster proof drives the Slack path
  via a real HTTP call to `remediation-executor`'s `/approvals/:id/respond` endpoint (the same
  endpoint a real Slack-forwarded click would hit), not a bare in-process broker call, since the
  broker is now a real, separate process — this is a strictly stronger proof of the same claim,
  not a narrowing.
- **(New this pass, fixing a blocking fresh-review finding.)** The design's Architecture section
  says "a UI 'Apply' action ... and a Slack/webhook flow ... both call the same
  `ApprovalBroker.request()`/`.respond()`." The original Phase 6/7 draft implemented `.request()`
  for both surfaces but only ever wired `.respond()` for the Slack/webhook surface — the UI could
  request but never resolve an approval. This revision adds the missing UI-side call to
  `.respond()`, routed through a new, token-free custody mechanism (`CustodyCapturingNotificationSink`
  + `POST /apply/:approvalId/resolve`) rather than exposing the broker's raw `callbackToken` to the
  browser — a stronger reading of the design's own intent ("both surfaces gate the same underlying
  approval broker"), not a narrowing of it. This directly honors the user's explicit brainstorming
  decision ("Both from the start") rather than quietly downgrading the UI to request-only.
- **(New this pass.)** `ApprovalLifecycleEvent` (Phase 2) gains one new optional field,
  `channel?: 'ui'|'external'`, not present in the original draft — additive, forced by the
  token-custody redesign so the evidence log can show which surface resolved an approval (Durable
  Decision 8).
- **(New this session, explicit user directive.)** The design doc's Success Criteria and Testing
  Strategy make no mention of a UI confirmation code — this is a new safeguard, added at the
  user's explicit request after a second fresh-review pass surfaced the network-reachability
  widening above, not implied by the original design. It is purely additive on top of the
  already-approved token-custody mechanism (widens `POST /apply`'s response shape, adds a body
  field to the resolve endpoint) and does not change the design's core approach, its RBAC model, or
  its Pod topology.
- **(New this session.)** `remediation-executor`'s UI-path confirm route is renamed from
  `POST /apply/:approvalId/confirm` to `POST /apply/:approvalId/resolve` (Durable Decision 10,
  fixing a minor fresh-review finding) — a pure rename, no behavior change beyond the new
  confirmation-code requirement itself.

## Recommended Defaults
- Pre-delete safety check: `execute-delete-resource.ts` performs a `get` immediately before
  `delete` and treats "already gone" (404 on `get`) as a successful, idempotent no-op rather than
  an error — narrow, cheap defense against a stale/replayed action. Not blocking; a reviewer could
  ask to drop the `get` and this stays a one-line change.
- The generic-webhook and Slack notification sinks fan out simultaneously when both
  `ORBITAL_SLACK_WEBHOOK_URL` and a new `ORBITAL_APPROVAL_WEBHOOK_URL` are configured (mirrors
  `triggerRun()`'s existing "deliver to both if both configured" pattern for verdicts). Not
  blocking.
- **(New this pass.)** The UI's Approve/Reject buttons, once clicked, do not re-enable themselves
  after a `409 already_resolved_or_unknown` response (only after a genuine network-failure
  `undefined` response) — a UX judgment call favoring "don't invite a confusing second click on an
  already-dead approval" over "always let the human retry." Not blocking; a reviewer could ask for
  different re-enable semantics and this stays a small, local UI change (Phase 7).
- **(Revised this session.)** `server` itself still has no application-level auth of any kind
  (session/API-key) — that remains an explicit, already-accepted, carried-over limitation of the
  whole control room, and this plan still does not invent a new auth layer for `server` (out of
  scope per the user's own explicit choice). **What changed this session:** reaching `server` is no
  longer sufficient, by itself, to resolve a pending approval — `POST /apply/:approvalId/resolve`
  additionally requires the `confirmationCode` returned only in the original `/apply` response
  (Durable Decision 9), narrowing (not eliminating) the network-reachability trust boundary
  specifically for the resolve action. Not blocking; flagged for the user's awareness below (see
  Findings) as the accepted remaining scope of "no real auth on `server`."

---

## Architecture Decision — write-capable RBAC identity shape

**Context:** The design doc explicitly flagged this as unresolved ("whether it's a wholly new
Deployment+ServiceAccount, or an in-process addition to the existing orchestrator container with
a second, distinct ServiceAccount mounted"). `OPEN-1` (this repo's own prior real fork, resolved
2026-09-10) already established the controlling platform fact: *"a pod's mounted ServiceAccount
token is fixed to `spec.serviceAccountName`; you cannot mount a second, different ServiceAccount's
token into the same pod for a second in-process client"* (`docs/plans/2026-09-10-network-orbit-plan.md:146`).

**Decision:** A second Deployment/Pod (`remediation-executor`), its own ServiceAccount
(`orbital-remediation`), Role, and ClusterRole. Code lives inside the existing
`packages/orchestrator` codebase (new `src/remediation/` subdirectory, new build entrypoint,
same built Docker image, different `command:` — mirrors exactly how `orchestrator` and `server`
already share one image with two different `command:`s today) — satisfying the design's "wired
into the orchestrator" framing at the code level while satisfying the RBAC-isolation requirement
at the Pod level.

**Alternatives considered:**
- **A manually-provisioned long-lived `kubernetes.io/service-account-token` Secret for a second
  ServiceAccount, mounted as an extra volume into the EXISTING orchestrator Pod.** This is
  technically possible (the legacy long-lived-token mechanism still works) and would avoid the
  cross-pod evidence-log problem entirely (same process, same `JsonlAuditStore` instance,
  single-writer constraint trivially satisfied). **Rejected** because: (1) it uses a
  non-auto-rotating, non-audience-scoped legacy token — a real, Kubernetes-documented weaker
  security property, ironic for the more sensitive write path to use the weaker credential
  mechanism than every read-only orbit already uses; (2) a full compromise of the orchestrator
  process (not just "a misbehaving triage model," which is already separately mitigated by
  deterministic, non-LLM action construction — see below) would still be able to reach both
  credentials, since they'd sit in the same process/filesystem; (3) it muddies the design's own
  explicit "new, separate write-capable execution path" language into "a second credential file in
  the same path."
- **RBAC impersonation** (grant the read-only ServiceAccount `impersonate` on the write
  ServiceAccount, keep one Pod/one mounted token). **Rejected outright** — this would let anything
  that can reach the read-only orbit's K8s client (including, in the worst case, a compromised
  triage/verdict model's tool-dispatch path) escalate to write capability by impersonating, which
  directly defeats the design's own stated success criterion ("a compromised or misbehaving triage
  model can never reach write capability through this path").

**Why the "compromised triage model" threat is already handled independent of Pod topology:** the
design's hard requirement is that `RemediationAction` construction is deterministic code, never an
LLM tool call — the triage/verdict model has no dispatch path to the write action at all, in any
of the three topologies above. Pod separation instead defends against a different, more severe
threat (a fully compromised orchestrator process reaching every credential in its own memory/
filesystem), which is the threat the chosen option (separate Pod) actually closes and the rejected
legacy-token option does not.

---

## Architecture Decision — UI approve/reject without Slack/webhook

**Context (blocking fresh-review finding):** the original Phase 6/7 draft only ever called
`POST /apply`, which calls `broker.request()` and returns `202 {approvalId}`. Resolving that
approval (`POST /approvals/:id/respond`) requires a `callbackToken` that
`InMemoryApprovalBroker.request()` (`../shield/packages/hitl/src/broker.ts:37`) generates fresh
per-request and delivers **exclusively** via `NotificationSink.notify()` (Slack/webhook). Nothing
in the original draft gave the UI this token, and `values.yaml` ships both Slack and webhook URLs
empty by default — so on a fresh install with only the UI configured, every "Apply" click silently
times out after 15 minutes with no way for any human, through any surface, to approve it. This
directly contradicts the design's Success Criterion ("A human can approve or reject from the
control-room UI ... AND via a Slack/webhook approval flow") and the user's own explicit,
considered choice during brainstorming ("Both from the start," deliberately against the
recommended Slack-only-first option).

**Decision:** `remediation-executor` (the same process that already owns the
`InMemoryApprovalBroker` instance) captures a private copy of each request's real token, server-side,
at the one moment it is ever produced — inside its own `NotificationSink.notify()` callback — via a
new decorator:

```ts
// packages/orchestrator/src/remediation/custody-store.ts
export class CustodyCapturingNotificationSink implements NotificationSink {
  private readonly custody = new Map<string, string>(); // approvalId -> callbackToken
  constructor(private readonly inner: NotificationSink) {}
  async notify(request: ApprovalRequest & { callbackToken: string }): Promise<void> {
    this.custody.set(request.id, request.callbackToken);
    return this.inner.notify(request); // Slack/webhook still receive the real token, unchanged
  }
  take(approvalId: string): string | undefined {
    const token = this.custody.get(approvalId);
    this.custody.delete(approvalId); // single-use: cleared whether or not resolution succeeds
    return token;
  }
}
```

A new internal endpoint on `remediation-executor`'s `http-server.ts`,
`POST /apply/:approvalId/resolve { outcome: 'approve'|'reject', by?: string }` (**no token in the
request at all**), calls `custodySink.take(approvalId)` and, if found, calls
`broker.respond(approvalId, token, outcome, by ?? 'control-room-ui', nowIso())` internally — 200 on
`true`, `409 { error: 'already_resolved_or_unknown' }` on `false`. `server` exposes this to the
browser as `POST /api/verdicts/:id/apply/respond { approvalId, outcome, by? }` (Phase 6), which the
UI's new Approve/Reject buttons call (Phase 7) using the `approvalId` already returned to it by the
original `/apply` call — the raw `callbackToken` is never generated for, stored by, or transmitted
to the browser at any point in this path.

**Alternatives considered:**
- **Have `server` call `broker.request()` directly instead of `remediation-executor`, so `server`
  itself holds the token in-process.** Rejected: `server`'s own `JsonlAuditStore` is constructed
  read-only and its Pod has no K8s write RBAC at all (Durable Decision 3) — moving the broker
  into `server` would either require giving `server` the write ServiceAccount (defeating the whole
  point of the separate-Pod trust boundary) or splitting the broker instance from the execution
  path (`respond()` and `executeDeleteResource()` would then live in different processes, racing
  each other over the network for no benefit). Keeping the broker where the write RBAC already
  lives, and only adding a thin custody decorator around its existing notifier, is strictly
  smaller and doesn't re-open Durable Decision 3.
- **Return the raw `callbackToken` to the browser in the original `POST /apply` `202` response
  body, and have the UI hold it client-side (in React state) until the human clicks
  Approve/Reject.** Rejected: this makes the token visible in browser memory, dev tools, and any
  client-side logging/error-reporting tooling for the full pending window (up to 15 minutes) —a
  strictly weaker custody boundary than keeping it exclusively server-side, for no functional
  gain (the UI has no legitimate use for the raw token; it only ever needs to say "approve" or
  "reject" for an `approvalId` it already possesses).
- **Give the UI's approve/reject action its own separate, UI-specific token minted by `server`,
  independent of the broker's real `callbackToken`.** Rejected as unnecessary indirection: it would
  require `server` to track its own token store (persistence/expiry semantics duplicating what the
  broker's `pending` map + custody store already do) purely to reinvent "does this caller have
  legitimate access," when the real answer for the UI path is "network reachability to `server`,"
  not "possession of a token" (see below) — a synthetic token would only be theater.

**What authorizes a UI click to approve/reject:** exactly what already authorizes reaching
`server`'s existing read endpoints and the original `/apply` POST today — network reachability to
`server` (`kubectl port-forward`, or an operator-fronted Ingress with its own auth, out of scope of
this feature). Confirmed via a project-wide grep of `packages/server/src`: **zero** auth/session/
API-key code exists anywhere in `server` today. This plan does not invent a new auth layer for
`server` — doing so is a scope expansion beyond this finding's fix, with no existing convention in
this codebase to follow, and is explicitly flagged as a **known, carried-over limitation of the
whole control room, not a new gap this fix introduces**: anyone who could already view a verdict
and click the original "Apply" button today can, under this fix, also click Approve/Reject — a
strictly *narrower* new capability than the write action the original draft already exposed to
that same audience.

**What authorizes a Slack/webhook click:** unchanged from the original plan — possession of the
real, unguessable, crypto-random 32-byte `callbackToken` embedded in the Slack/webhook-delivered
link, timing-safe-compared by the broker itself (`crypto.timingSafeEqual`,
`../shield/packages/hitl/src/broker.ts:24-29`). This is a bearer-capability model, independent of
any human identity — exactly how the extracted `hitl` broker already works, untouched by this fix.

**Replay and double-resolution:** `InMemoryApprovalBroker.respond()` is already idempotent-safe —
the first successful call deletes the pending entry (`broker.ts:70-73`), so any subsequent call
(a duplicate UI click, a stale Slack link clicked after the UI already resolved it, or vice versa)
returns `false`. `remediation-executor`'s new `/apply/:approvalId/resolve` endpoint and the
existing `/approvals/:id/respond` endpoint must both map a `false` return to `409`, not `200`
(**new required spec assertion**, added to Phase 4/6 below) — the UI must render "already
resolved," not a false success. `CustodyCapturingNotificationSink.take()` additionally deletes its
own map entry on first read (whether or not the subsequent `broker.respond()` call actually
succeeds), so a stolen/replayed custody token has, at most, one single use before it is gone —
matching the broker's own single-resolution guarantee rather than adding a weaker, independent one.

**Race between UI and Slack:** whichever surface resolves first wins; the other becomes a `409`
no-op. No inconsistent state is possible because `InMemoryApprovalBroker`'s own `pending` map is
the single source of truth, and only one `respond()` call can ever succeed per `id` — this is the
concrete mechanism behind Durable Decision 5's "interchangeable alternates, not a sequential
hand-off" framing.

**(Superseded/extended this session — see the new section immediately below.)** The `false → 409`
mapping described above for `POST /apply/:approvalId/resolve` is now the SECOND of two gates, not
the first: the new `confirmationCode` check (Durable Decision 9) runs before the custody-token
lookup and can itself reject with `403` — see "Architecture Decision — UI confirmation-code
safeguard" for the full ordering and reasoning.

---

## Architecture Decision — UI confirmation-code safeguard

**Context (advisory finding from a second, independent fresh-review pass, accepted per explicit
user directive):** the token-custody mechanism above (Durable Decision 7) is mechanically sound,
but it has a side effect the original review didn't examine: it collapses "who can *request* an
apply" and "who can *resolve* an apply" into the same audience. Before this feature existed at all,
resolving a pending approval required possessing the real, Slack/webhook-delivered `callbackToken`
— an anonymous network-reachable caller could request an approval but not single-handedly resolve
it. After Durable Decision 7's custody fix, the SAME anonymous, network-reachable, unauthenticated
caller can now do both, because `server` has zero application-level auth of any kind
(`packages/server/src` grepped fresh, confirmed empty — same finding already on record in the
Assumption Ledger above). This is a genuine widening of who can single-handedly trigger this
project's first live, destructive cluster-write action, not a narrowing, contradicting what the
prior pass's revision implicitly assumed. The user was asked directly: ship as-is (network
reachability is already `server`'s existing trust boundary, identical to every other endpoint,
including the original `/apply` request itself) vs. add a lightweight safeguard first — and chose
to add one, explicitly against the router's own recommendation to ship as-is. That choice is
honored here without re-litigating it.

**Decision:** `POST /apply`'s `202` response gains a second field, `confirmationCode` — a fresh,
independent, crypto-random secret (32 bytes, same entropy as `callbackToken`, generated via
`crypto.randomBytes(32).toString('hex')`), issued by a new `ConfirmationCodeStore`
(`packages/orchestrator/src/remediation/custody-store.ts`, a sibling class in the SAME file as
`CustodyCapturingNotificationSink` — reusing the existing custody-store module rather than
inventing a second bespoke storage mechanism elsewhere) at the exact moment `handleApplyRequest()`
generates `approvalId`, and returned ONLY in that one original response body — never delivered via
Slack/webhook, never regenerable after the fact. The renamed `POST /apply/:approvalId/resolve`
(Durable Decision 10) now requires `{outcome, by, confirmationCode}`; `remediation-executor` calls
`confirmationCodes.consumeIfValid(approvalId, confirmationCode)` **first, before touching the
custody store or the broker at all**. A missing, wrong, or already-consumed code returns
`403 {error:'invalid_confirmation_code'}` immediately — the custody-token lookup and
`broker.respond()` are never reached in that case, so a caller without the code cannot even probe
whether an approval is still pending. Only once the code is validated does the existing
custody-token/broker flow (described above) run unchanged.

```ts
// packages/orchestrator/src/remediation/custody-store.ts (sibling class, same file)
export class ConfirmationCodeStore {
  private readonly codes = new Map<string, string>(); // approvalId -> confirmationCode
  issue(approvalId: string): string {
    const code = crypto.randomBytes(32).toString('hex');
    this.codes.set(approvalId, code);
    return code;
  }
  /** Deletes ONLY on a genuine match -- see "Why a wrong guess must not consume the code" below. */
  consumeIfValid(approvalId: string, provided: string | undefined): boolean {
    const stored = this.codes.get(approvalId);
    if (!stored || !provided) return false;
    const a = Buffer.from(stored, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    const matches = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (matches) this.codes.delete(approvalId);
    return matches;
  }
}
```

**Why this proves "same requester" without inventing auth:** the code is generated at the same
instant as `approvalId` and returned exclusively in that one HTTP response. No other party —
including one who can freely reach `server`'s other endpoints, or who guesses/enumerates
`approvalId`s (themselves UUIDs, already unguessable) — ever receives it through any channel. Its
possession is evidence of exactly one fact: this HTTP client already saw the original `/apply`
response. That is a narrower, purpose-built claim than "this human is authenticated" — which is
precisely why it does not need session storage, login, or an identity system to implement, and why
it stays a lightweight safeguard rather than becoming the out-of-scope auth system the user
explicitly chose not to build.

**Why a wrong guess must not consume the code (deliberate deviation from
`CustodyCapturingNotificationSink.take()`'s pattern):** the existing custody-token `take()` deletes
unconditionally on read, which is correct there because that call has no "wrong value" concept —
whoever is asking for the token by `approvalId` already had the right, internal, code-level
capability to ask (it's only ever called from inside the resolve/respond handlers, never
attacker-suppliable). `confirmationCode`, by contrast, is attacker-*suppliable* — any network caller
can submit any guess. If a wrong guess deleted the real code the same way `take()` does, one
unauthenticated wrong guess would permanently lock the legitimate requester out of their own
pending approval — a self-inflicted denial-of-service that would make the safeguard actively worse
than no safeguard at all. `consumeIfValid()` therefore deletes only on a genuine match. This is safe
against brute-forcing precisely because the code has the same entropy as `callbackToken` (32 random
bytes): guessing it is computationally infeasible within the 15-minute approval window regardless of
how many guesses are attempted, so no attempt-limiting/lockout mechanism is needed to compensate —
the same no-rate-limiting trust assumption this codebase already makes for the broker's own token.

**Alternatives considered:**
- **Rely on `server`'s existing network-reachability boundary alone (no new code) and accept the
  finding as-is.** This was the router's own recommendation. **Rejected by the user's explicit,
  considered choice** — honored here without re-litigating it, per this task's own instruction.
- **Build real session/API-key auth on `server`.** Would close the gap more completely, but is
  explicitly out of scope: the user chose the lightweight safeguard specifically to avoid this
  scope, and no existing convention in this codebase (no login system, no user model, no session
  store anywhere in `packages/server`) would make this a small change — it is a separate, future,
  cross-cutting feature, not a fix-sized addition to this plan.
- **Have the human copy the raw `callbackToken` itself into the UI (instead of a separate
  code) and send it back on resolve.** Rejected: this is the exact browser-exposure problem Durable
  Decision 7 already rejected (raw token visible in browser memory/dev tools/logging for the full
  pending window) — reusing it here would reopen that already-closed weakness instead of adding an
  independent, narrower-purpose secret.
- **Rate-limit or lock out `POST /apply/:approvalId/resolve` after N wrong `confirmationCode`
  attempts, instead of making wrong guesses non-destructive.** Rejected as unnecessary complexity:
  this project has no existing rate-limiting infrastructure anywhere, the code's entropy already
  makes brute-forcing infeasible without one, and a lockout mechanism would itself become a new
  denial-of-service surface (an attacker deliberately tripping the lockout to deny the legitimate
  human their own approval) — worse than the problem it would solve.

**UI-side storage of the code (Phase 7):** `VerdictDetail.tsx` holds `confirmationCode` in simple
React component state, set once from `applyVerdict()`'s response alongside the existing
`approvalId` state, and read back when the human clicks Approve/Reject. It is deliberately **not**
persisted to `localStorage`/`sessionStorage`/a URL param — this is a single-page, synchronous
user flow (apply, then approve/reject, within one open tab), and persisting a bearer-style secret
beyond that flow's natural lifetime would trade a small UX inconvenience (a page reload between the
two clicks loses the code) for a real, unnecessary widening of where the secret lives. If the code
is lost (reload, tab close), the pending approval is not lost — it still resolves via the unchanged
Slack/webhook path if configured, or simply times out fail-closed after 15 minutes like any other
unresolved approval (Risks table, existing "broker-restart data loss" risk row's same acceptance
rationale applies here). This is an accepted, explicitly-stated limitation, not a bug.

**Why this doesn't become full session-based auth:** there is no login, no identity, no persisted
credential, and no server-side session store — `confirmationCode` proves only "same HTTP client
that made the original request," scoped to exactly one `approvalId`, for exactly one use. Building
real auth (accounts, sessions, or API keys protecting every `server` endpoint) remains a separate,
explicitly out-of-scope, future feature, exactly as communicated to the user.

---

## Phase Dependency Map
- Phase 1 (`hitl` extraction): no dependencies, creates `packages/core/src/hitl/*`, enables 3-6.
- Phase 2 (`RemediationAction` schema + approval-log bridge): depends on Phase 1's `hitl` types,
  creates `Verdict.remediationAction` + `appendApprovalEvent()`. **Revised this pass:**
  `ApprovalLifecycleEvent` also gains an optional `channel?: 'ui'|'external'` field (Durable
  Decision 8) — small, additive, forced by the token-custody redesign so the evidence log can show
  which surface resolved an approval. Enables 3, 4, 6.
- Phase 3 (deterministic binding resolver): depends on Phase 2's schema, creates populated
  `Verdict.remediationAction` for real verdicts, enables 4's real end-to-end test data and 8.
  **Unchanged this pass.**
- Phase 4 (`remediation-executor` subsystem + orchestrator audit-append endpoint): depends on
  Phase 1 + 2, creates the write-capable execution path, enables 5, 6, 8. **Revised this pass
  (forced, not optional):** the token-custody mechanism can only live in the same process that
  owns the `InMemoryApprovalBroker` instance, i.e. `remediation-executor` — adds
  `custody-store.ts` (`CustodyCapturingNotificationSink`) and a new
  `POST /apply/:approvalId/resolve` internal HTTP route. **Further revised this session (explicit
  user directive, closing an advisory finding):** `custody-store.ts` gains a sibling
  `ConfirmationCodeStore` class (Durable Decision 9); `handleApplyRequest()`'s return shape widens
  to `{approvalId, confirmationCode}`; the (renamed, was `/confirm`) resolve route now validates
  `confirmationCode` before touching the custody store or broker at all.
- Phase 5 (Helm): depends on Phase 4's built artifacts (new commands/ports), creates the deployable
  infrastructure, enables 8. **Unchanged this pass** — the new confirm route lives on the SAME
  `remediation-executor` Service/port, already reachable only from `server`'s Pod per the existing
  `remediation-networkpolicy.yaml` ingress rule; no new Service, Deployment, RBAC, or NetworkPolicy
  rule is needed. **Confirmed still unchanged this session** — the `confirmationCode` safeguard is
  entirely a request/response body-shape change on the same existing route; it does not touch
  Helm, RBAC, or NetworkPolicy in any way (explicitly checked, per this session's own instruction
  not to touch Phase 5 unless genuinely forced).
- Phase 6 (`server` wiring): depends on Phase 4 (calls its API) + Phase 2 (reads
  `remediationAction`), creates the public API surface, enables 7, 8. **Revised this pass:** adds
  `POST /api/verdicts/:id/apply/respond` (proxies to Phase 4's new confirm route) and an explicit
  placement note for the `events.controller.ts` `remediation-status` branch. **Further revised this
  session:** `/apply/respond`'s request body gains a required `confirmationCode` field, proxied
  through unchanged (never inspected/logged by `server` itself, just relayed) to the renamed
  `/apply/:approvalId/resolve` route; the `/apply` proxy's relayed response body now also includes
  `confirmationCode` (no controller code change — it already relays verbatim).
- Phase 7 (UI): depends on Phase 6's API, creates the human-facing "Apply" flow, enables 8's UI-path
  proof. **Revised this pass:** adds the missing Approve/Reject buttons for the pending state,
  wired to Phase 6's new `/apply/respond` endpoint — this is the literal fix for the blocking
  finding's "no way for any human, through any surface, to approve it" gap. **Further revised this
  session:** `VerdictDetail.tsx` holds the new `confirmationCode` in component state alongside the
  existing `approvalId` state, and sends it on every Approve/Reject click.
- Phase 8 (live-cluster proof): depends on all of the above. **Revised this pass (forced):** adds
  new scenarios proving the UI's custody-based, token-free approve/reject path actually deletes/
  preserves the real binding on a real cluster — without this, the fixed capability would remain
  unproven, matching this being a `critical_path` feature. **Further revised this session:**
  Scenarios 4-6 updated to route through the renamed endpoint and include `confirmationCode`; a new
  Scenario 7 proves a missing/wrong code is rejected (`403`) and leaves the resource untouched,
  without permanently locking out the legitimate, correctly-coded follow-up call.

---

## Phase Plan

### Phase 1 — Extract `hitl` into `packages/core/src/hitl/` (strategy: mvp_first)
**Objective:** Own a byte-for-byte-equivalent, provenance-headed copy of `shield`'s `hitl` package.
**Files:**
- Create `packages/core/src/hitl/types.ts`, `broker.ts`, `webhook-notification-sink.ts`,
  `index.ts` — ported from `../shield/packages/hitl/src/{types,broker,webhook-notification-sink,index}.ts`
  at commit `5186f7666df26fb4437b401290150366676e3019`, with the exact header convention already
  used by `audit-log/index.ts` (`// Ported from shield@5186f76...:packages/hitl/src/<file>.ts`).
  Only change from the source: replace the shield-specific `[SHIELD]` console-log prefixes with
  `[ORBITAL]` (matching how ported `jsonl-store.ts` kept `[SHIELD]` — **do not** change that
  existing file; this is a fresh port, follow the same literal-copy convention `audit-log/*.ts`
  established, i.e. actually keep `[SHIELD]` verbatim for full byte-parity with the ADR's own
  "ported code is byte-for-byte, not rewritten" convention — do not invent a new prefix).
- Create `packages/core/src/hitl/broker.spec.ts`, `webhook-notification-sink.spec.ts` — ported from
  `../shield/packages/hitl/src/index.spec.ts` and `webhook-notification-sink.spec.ts` verbatim
  (same convention as Phase 0's original 3 extractions bringing their spec files along).
- Modify `packages/core/src/index.ts`: add `export * from './hitl/index.js';` **after** the
  existing `export * from './audit-log/index.js';` line. **Do NOT** add this export to
  `packages/core/src/verdict/index.ts` — `hitl/broker.ts` imports Node's `crypto`, which breaks
  the browser-safe `verdict` subpath's zero-node-builtin contract (`tsup.config.ts`'s own doc
  comment).
- Modify `packages/core/package.json`: no dependency change (hitl is zero-dep).

**Dependencies:** none.
**Allowed scope:** `packages/core/src/hitl/*`, one line in `packages/core/src/index.ts`.
**Out-of-scope drift:** do not touch `audit-log/*.ts`, `verdict/*.ts`, or any other package.
**Expected artifacts:** `packages/core/src/hitl/{types,broker,webhook-notification-sink,index}.ts`
+ their 2 spec files, all passing.
**Required checks:** `pnpm -F @orbital/core typecheck && pnpm -F @orbital/core test`.
**Checkpoint type:** none. **Exit criteria:** `pnpm -F @orbital/core test` green including the 2
new spec files; `grep -n "from './hitl" packages/core/src/verdict/index.ts` returns nothing.

Steps:
1. `diff` the 4 shield source files against nothing (fresh copy) — write them verbatim with the
   provenance header prepended, into the 4 new files above.
2. Copy the 2 spec files verbatim, updating only their relative import paths (`./broker.js` /
   `./webhook-notification-sink.js` instead of `./index.js` from the source's flatter layout, if
   the source specs import from `./index`; verify against the actual source spec file's imports
   before assuming — same "check the spec's own imports independently" gotcha already recorded in
   `patterns.md`).
3. Run `pnpm -F @orbital/core test` — expect all existing + 2 new spec files green.
4. Add the barrel export line to `src/index.ts`; run `pnpm -F @orbital/core typecheck`.
5. Commit: `git add packages/core/src/hitl packages/core/src/index.ts && git commit -m "feat(core): extract hitl approval broker from shield"`.

---

### Phase 2 — `RemediationAction` schema + approval-lifecycle audit bridge (strategy: mvp_first)
**Objective:** A new, additive `Verdict.remediationAction` field and a dedicated bridge appending
approval-lifecycle events to the evidence log, mirroring `verdict-log.ts`'s established pattern.
**Files:**
- Create `packages/core/src/verdict/remediation-action.ts`:
  ```ts
  import { z } from 'zod';

  export const RemediationResourceKindSchema = z.enum(['RoleBinding', 'ClusterRoleBinding']);
  export type RemediationResourceKind = z.infer<typeof RemediationResourceKindSchema>;

  export const RemediationActionSchema = z.object({
    type: z.literal('DeleteResource'),
    resourceKind: RemediationResourceKindSchema,
    name: z.string(),
    namespace: z.string().optional(), // present for RoleBinding, absent for ClusterRoleBinding
  });
  export type RemediationAction = z.infer<typeof RemediationActionSchema>;
  ```
- Modify `packages/core/src/verdict/verdict.ts`: import `RemediationActionSchema` from
  `./remediation-action.js`; add `remediationAction: RemediationActionSchema.optional(),` as the
  LAST field of `VerdictSchema` (additive, optional — every existing verdict fixture across all 4
  orbits keeps parsing unchanged).
- Modify `packages/core/src/verdict/index.ts`: add `export * from './remediation-action.js';`
  (pure zod, zero node builtins — safe for the browser-safe subpath too).
- Create `packages/core/src/hitl/approval-log.ts`:
  ```ts
  import type { AuditEntry, AuditEntryInput } from '../audit-log/types.js';
  import type { RemediationAction } from '../verdict/remediation-action.js';

  /** Minimal structural subset of AuditStore — lets a remote HTTP-backed adapter (no read()/
   *  verifyChain()) satisfy this without a real AuditStore instance. audit-log/types.ts stays
   *  untouched, matching verdict-log.ts's own "never modify audit-log/*.ts" precedent. */
  export interface AuditAppender {
    append(input: AuditEntryInput): Promise<AuditEntry>;
  }

  export type ApprovalLifecycleEventType =
    | 'requested' | 'approved' | 'rejected' | 'timed_out' | 'executed' | 'outcome';

  export interface ApprovalLifecycleEvent {
    type: ApprovalLifecycleEventType;
    approvalId: string;
    verdictId: string;
    action: RemediationAction;
    timestamp: string; // ISO 8601, caller-supplied — never Date.now() inside
    by?: string;
    outcome?: 'success' | 'failure';
    errorMessage?: string;
    // New this pass (Durable Decision 8): which surface resolved the approval. Optional/additive —
    // only meaningful on 'approved'/'rejected' events; undefined for 'requested'/'timed_out'/
    // 'executed'/'outcome' (those aren't resolved BY a channel in this sense).
    channel?: 'ui' | 'external';
  }

  const APPROVAL_TOOL_PREFIX = 'remediation.';
  const APPROVAL_ACTOR = 'orbital-remediation-executor';
  const APPROVAL_COMPLIANCE_MAPPING = ['SOC 2'] as const;

  const DECISION_BY_EVENT_TYPE: Record<ApprovalLifecycleEventType, AuditEntryInput['decision']> = {
    requested: 'require_approval', approved: 'allow', rejected: 'block',
    timed_out: 'block', executed: 'log', outcome: 'log',
  };

  export async function appendApprovalEvent(
    store: AuditAppender, event: ApprovalLifecycleEvent,
  ): Promise<AuditEntry> {
    return store.append({
      timestamp: event.timestamp, actor: APPROVAL_ACTOR, tool: `${APPROVAL_TOOL_PREFIX}${event.type}`,
      args: {
        approvalId: event.approvalId, verdictId: event.verdictId, action: event.action,
        by: event.by, outcome: event.outcome, errorMessage: event.errorMessage,
        channel: event.channel, // new this pass — undefined for event types that don't set it
      },
      decision: DECISION_BY_EVENT_TYPE[event.type],
      compliance_mapping: [...APPROVAL_COMPLIANCE_MAPPING],
    });
  }

  export function parseApprovalEventFromEntry(entry: AuditEntry): ApprovalLifecycleEvent | undefined {
    if (!entry.tool.startsWith(APPROVAL_TOOL_PREFIX)) return undefined;
    const type = entry.tool.slice(APPROVAL_TOOL_PREFIX.length) as ApprovalLifecycleEventType;
    const args = entry.args as Record<string, unknown>;
    return {
      type, approvalId: args.approvalId as string, verdictId: args.verdictId as string,
      action: args.action as RemediationAction, timestamp: entry.timestamp,
      by: args.by as string | undefined,
      outcome: args.outcome as 'success' | 'failure' | undefined,
      errorMessage: args.errorMessage as string | undefined,
      channel: args.channel as 'ui' | 'external' | undefined, // new this pass
    };
  }
  ```
- Modify `packages/core/src/hitl/index.ts`: add
  `export * from './approval-log.js';` (already in the root-only barrel from Phase 1 — no new
  browser-safety concern, `approval-log.ts` itself has no node builtins, but it lives under `hitl/`
  which is root-barrel-only per Phase 1's rule).
- Create `packages/core/src/verdict/remediation-action.spec.ts`: schema round-trip tests — valid
  `ClusterRoleBinding` case (no `namespace`), valid `RoleBinding` case (`namespace` present), reject
  `type !== 'DeleteResource'`, reject `resourceKind` outside the enum.
- Create `packages/core/src/verdict/verdict.spec.ts` additive-safety test (or extend the existing
  one if a `verdict.spec.ts` already exists — `ls packages/core/src/verdict/*.spec.ts` first):
  parse `minimalVerdict()` (from `verdict-log.spec.ts`'s own helper, or an equivalent literal)
  WITHOUT `remediationAction` — must still parse; parse it WITH a valid `remediationAction` — must
  parse; parse it with an INVALID `remediationAction` shape — must throw (proves the field is
  wired into `VerdictSchema.parse`, not silently ignored).
- Create `packages/core/src/hitl/approval-log.spec.ts`: for each of the 6 event types, assert the
  resulting `AuditEntry.tool === 'remediation.<type>'`, `.decision` matches the table above,
  `.compliance_mapping === ['SOC 2']`; round-trip `parseApprovalEventFromEntry(await
  appendApprovalEvent(store, event))` equals the original event; a non-`remediation.*` entry (e.g.
  a real `verdict.append` entry) makes `parseApprovalEventFromEntry()` return `undefined`. **New
  this pass:** round-trip an `approved` event with `channel: 'ui'` and a separate `approved` event
  with `channel: 'external'` — both must survive `appendApprovalEvent` → `parseApprovalEventFromEntry`
  unchanged; an event with `channel` omitted (e.g. a `requested` event) must round-trip with
  `channel: undefined`, not a stored literal `null`/`"undefined"` string (proves the field is
  genuinely optional, not silently coerced).

**Dependencies:** Phase 1 (`hitl/index.ts` must exist to add `approval-log.ts` alongside it).
**Allowed scope:** `packages/core/src/verdict/*`, `packages/core/src/hitl/*`.
**Out-of-scope drift:** do not touch any orbit package, orchestrator, server, or UI yet.
**Expected artifacts:** `remediation-action.ts`, updated `verdict.ts`/`verdict/index.ts`,
`approval-log.ts`, updated `hitl/index.ts`, 3 new/extended spec files.
**Required checks:** `pnpm -F @orbital/core typecheck && pnpm -F @orbital/core test`.
**Checkpoint type:** none. **Exit criteria:** all 3 new/extended spec files pass; a literal existing
fixture verdict from any of the 3 other orbits (e.g. reuse `crash-loop-new-image`'s eval fixture
shape, or `vrd-0142.ts`) still round-trips through `VerdictSchema.parse` unchanged (regression
proof that the new field is genuinely additive).

---

### Phase 3 — Deterministic binding resolver + wire into `service-account-cluster-admin` (strategy: incremental)
**Objective:** `Verdict.remediationAction` gets populated, deterministically, from the SAME raw
`roleBindings`/`clusterRoleBindings` tool data the investigation already fetches — never from LLM
free text.
**Files:**
- Create `packages/orbit-workloads/src/investigations/find-offending-binding.ts`:
  ```ts
  import type { RemediationAction } from '@orbital/core';

  interface BindingSubject { kind?: string; name?: string; namespace?: string; }
  interface RoleBindingSummary { name?: string; namespace?: string; roleRef: { kind?: string; name?: string }; subjects: BindingSubject[]; }
  interface ClusterRoleBindingSummary { name?: string; roleRef: { kind?: string; name?: string }; subjects: BindingSubject[]; }

  const CLUSTER_ADMIN_ROLE_NAME = 'cluster-admin';

  function matchesSubject(subjects: BindingSubject[], serviceAccount: string, namespace: string): boolean {
    return subjects.some((s) => s.kind === 'ServiceAccount' && s.name === serviceAccount && s.namespace === namespace);
  }

  /**
   * Mirrors find-subject-pod.ts's established pattern (deterministic code re-derives an object's
   * identity from raw tool data using LLM-reported IDENTITY fields — namespace/serviceAccount —
   * never the object's own name, which the model never reliably knows). UNLIKE
   * findSubjectPod()'s fail-SAFE first-match-wins convention (acceptable for read-only evidence
   * display), this is fail-CLOSED: 0 or 2+ matches -> undefined, no RemediationAction ever
   * attached. Guessing between two candidate write targets is worse than offering no "Apply" at
   * all for that verdict.
   */
  export function findOffendingBinding(
    roleBindings: RoleBindingSummary[],
    clusterRoleBindings: ClusterRoleBindingSummary[],
    subject: { serviceAccount?: string; namespace: string },
  ): RemediationAction | undefined {
    if (!subject.serviceAccount) return undefined;
    const sa = subject.serviceAccount;
    const matchingClusterRoleBindings = clusterRoleBindings.filter(
      (crb) => crb.roleRef.name === CLUSTER_ADMIN_ROLE_NAME && matchesSubject(crb.subjects, sa, subject.namespace),
    );
    const matchingRoleBindings = roleBindings.filter(
      (rb) => rb.roleRef.name === CLUSTER_ADMIN_ROLE_NAME && matchesSubject(rb.subjects, sa, subject.namespace),
    );
    const total = matchingClusterRoleBindings.length + matchingRoleBindings.length;
    if (total !== 1) {
      if (total > 1) {
        console.warn(
          `[findOffendingBinding] ${total} bindings match serviceAccount "${sa}" in namespace ` +
          `"${subject.namespace}" -- refusing to auto-select a remediation target.`,
        );
      }
      return undefined;
    }
    if (matchingClusterRoleBindings[0]) {
      return { type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: matchingClusterRoleBindings[0].name! };
    }
    const rb = matchingRoleBindings[0]!;
    return { type: 'DeleteResource', resourceKind: 'RoleBinding', name: rb.name!, namespace: rb.namespace! };
  }
  ```
- Modify `packages/orbit-workloads/src/investigations/assemble-verdict.ts`:
  `assembleAndAppendVerdict()` gains a new, trailing OPTIONAL parameter
  `remediationAction?: RemediationAction`, spread into the constructed `verdict` object as
  `remediationAction`. Existing call sites in `crash-loop-new-image.ts`,
  `privileged-pod-appeared.ts`, `unusual-egress-from-events.ts` need ZERO changes (trailing
  optional param).
- Modify `packages/orbit-workloads/src/investigations/service-account-cluster-admin.ts`: after
  `const triage = TriageFindingSchema.parse(...)`, add
  `const remediationAction = findOffendingBinding(clusterData.roleBindings.roleBindings, clusterData.clusterRoleBindings.clusterRoleBindings, { serviceAccount: triage.subject.serviceAccount, namespace: triage.subject.namespace });`
  and pass it as the new 6th argument to `assembleAndAppendVerdict(...)` (re-verified this pass:
  the real current signature is `(ctx, triage, now, evidence, affectedAsset)` — 5 parameters —
  so the new trailing optional `remediationAction` param is the 6th, not the 5th; the earlier
  wording undercounted `affectedAsset`). Update the file's
  `clusterData` inline type annotation to include `roleBindings: { roleBindings: RoleBindingSummary[] }`
  and `clusterRoleBindings: { clusterRoleBindings: ClusterRoleBindingSummary[] }` shapes (import
  the summary interfaces, or a matching local type, from `find-offending-binding.ts`).
- Create `packages/orbit-workloads/src/investigations/find-offending-binding.spec.ts`: (1) the
  real fixture case — one ClusterRoleBinding matching `roleRef.name: 'cluster-admin'` + subject
  `{kind:'ServiceAccount', name:'suspicious-sa', namespace:'orbital-evals'}` → returns
  `{type:'DeleteResource', resourceKind:'ClusterRoleBinding', name:'suspicious-sa-cluster-admin'}`;
  (2) a synthetic namespaced-RoleBinding case → returns the `RoleBinding` variant with `namespace`
  populated; (3) zero matches → `undefined`; (4) two matches (same serviceAccount+namespace bound
  via both a RoleBinding AND a ClusterRoleBinding to `cluster-admin`) → `undefined` + one
  `console.warn` call (assert via `vi.spyOn(console, 'warn')`); (5) `subject.serviceAccount`
  undefined → `undefined` without inspecting the arrays.
- Extend `packages/orbit-workloads/src/investigations/service-account-cluster-admin.spec.ts` (or
  create it if it doesn't exist — check first): assert the real fixture's produced `Verdict` has
  `remediationAction` populated exactly as case (1) above.

**Dependencies:** Phase 2 (`RemediationAction` type, `@orbital/core` export).
**Allowed scope:** `packages/orbit-workloads/src/investigations/*`.
**Out-of-scope drift:** do not touch `crash-loop-new-image.ts`/`privileged-pod-appeared.ts`/
`unusual-egress-from-events.ts` beyond the zero-change trailing-optional-param compatibility (no
edits needed, but re-run their specs to confirm).
**Expected artifacts:** `find-offending-binding.ts` + spec, updated `assemble-verdict.ts`,
`service-account-cluster-admin.ts`.
**Required checks:** `pnpm -F @orbital/orbit-workloads typecheck && pnpm -F @orbital/orbit-workloads test`.
**Checkpoint type:** none. **Exit criteria:** all 5 new resolver-spec cases pass; the existing
`evals/src/fixtures/cluster-admin-sa.fixture.ts`-driven recall/score test (in
`evals/src/exit-gate-phase3.integration.spec.ts` or `scorer.spec.ts`) still passes unchanged
(regression proof this addition doesn't perturb the existing recall≥0.8 contract).

---

### Phase 4 — `remediation-executor` subsystem + orchestrator audit-append endpoint (strategy: incremental)
**Objective:** The actual write-capable execution path: a new subprocess (deployed as a second
Pod in Phase 5) that receives an apply request, runs the approval broker, executes the K8s delete
on approval, and durably logs every lifecycle step via a callback into `orchestrator`.
**Files:**
- Modify `packages/orchestrator/package.json`: add `"@kubernetes/client-node": "^2.0.0"` to
  `dependencies` (same version ADR 0003 already pinned for `orbit-workloads`).
- Create `docs/decisions/0003-kubernetes-client.md` addendum (append a new `## Addendum —
  packages/orchestrator` section, do not renumber): "`packages/orchestrator`'s new
  `src/remediation/` subsystem (this plan) also depends on `@kubernetes/client-node@^2.0.0` for
  the identical reasons already accepted in this ADR (typed client, no shell-injection surface) —
  same library, new consuming package, no new alternatives evaluated."
- Create `packages/orchestrator/src/remediation/kube-client.ts`: `createRemediationKubeClients()`
  → `{ rbac: RbacAuthorizationV1Api }`, identical construction pattern to
  `orbit-workloads/src/kube-client.ts` (`KubeConfig.loadFromDefault()` — the separation from the
  read-only orbits comes entirely from Helm's `serviceAccountName: orbital-remediation` on this
  Pod, not from any code-level difference).
- Create `packages/orchestrator/src/remediation/execute-delete-resource.ts`:
  `executeDeleteResource(rbac, action: RemediationAction): Promise<{ok:boolean; error?:string}>`.
  Never throws. Logic: `get` first (`rbac.readNamespacedRoleBinding`/`rbac.readClusterRoleBinding`)
  — a 404 on `get` returns `{ok:true}` (idempotent no-op, per Recommended Defaults); any other
  `get` error returns `{ok:false, error}`; a successful `get` proceeds to `delete`
  (`rbac.deleteNamespacedRoleBinding`/`rbac.deleteClusterRoleBinding`), catching and returning
  `{ok:false, error: err.message}` on failure, `{ok:true}` on success.
- Create `packages/orchestrator/src/remediation/audit-client.ts`: `RemoteAuditAppender` class
  implementing `AuditAppender` (from `@orbital/core`) — `append(input)` POSTs `input` as JSON to
  `${baseUrl}/internal/audit-events`, throws on non-2xx or network failure (mirrors
  `WebhookNotificationSink.notify()`'s own "propagate, let the caller's existing non-fatal catch
  handle it" convention — here the caller is `appendApprovalEvent()`'s own call sites in
  `approval-flow.ts`, which must NOT let an audit-append failure crash the approval flow itself;
  wrap each call site in its own try/catch + `console.error`, matching `AuditLogger.log()`'s own
  non-fatal SIEM-sink pattern).
- Create `packages/orchestrator/src/remediation/slack-notification-sink.ts`: `SlackNotificationSink`
  implementing `NotificationSink` — renders `request.decision.tool`/`args` + a confirm-link
  (`${uiBaseUrl}/api/approvals/${request.id}/confirm?token=${callbackToken}`) into the SAME plain
  `{text: ...}` Slack payload shape `deliverToSlack()` already uses, reusing an exported
  `escapeSlackText()` (promote it from `packages/orchestrator/src/delivery/slack.ts` — export it,
  no behavior change — for reuse here, since the interpolated verdict title/action text is still
  cluster-derived and must be escaped the same way).
- **Create `packages/orchestrator/src/remediation/custody-store.ts` (originally created to fix a
  blocking finding; gains a third class this session per an explicit user directive closing an
  advisory finding).** Three small, in-process, `Map`-backed pieces of bookkeeping state that live
  alongside the `InMemoryApprovalBroker` instance itself (never persisted, never shared across
  processes — same lifetime/durability posture as the broker's own `pending` map, which is
  already accepted as MVP-acceptable per the existing "broker-restart data loss" risk row below):
  ```ts
  import * as crypto from 'node:crypto';
  import type { ApprovalRequest, NotificationSink } from '@orbital/core';

  /** Captures a private copy of each request's real callbackToken, server-side, at the one moment
   *  the broker ever produces it (inside notify()). Lets the UI's token-free confirm/reject path
   *  resolve a pending approval without the raw token ever reaching server or the browser. The
   *  wrapped `inner` sink (Slack/webhook fan-out) still receives the unmodified request/token. */
  export class CustodyCapturingNotificationSink implements NotificationSink {
    private readonly custody = new Map<string, string>(); // approvalId -> callbackToken
    constructor(private readonly inner: NotificationSink) {}
    async notify(request: ApprovalRequest & { callbackToken: string }): Promise<void> {
      this.custody.set(request.id, request.callbackToken);
      return this.inner.notify(request);
    }
    /** Single-use: deletes on read whether or not the caller's subsequent broker.respond() call
     *  actually succeeds, matching the broker's own single-resolution guarantee. */
    take(approvalId: string): string | undefined {
      const token = this.custody.get(approvalId);
      this.custody.delete(approvalId);
      return token;
    }
  }

  /** Tracks which surface (UI vs. Slack/webhook) resolved a given pending approval, purely for
   *  the evidence log's new `channel` field (Durable Decision 8) -- InMemoryApprovalBroker's own
   *  ApprovalOutcome has no channel concept, so approval-flow.ts's resolution continuation can't
   *  derive it from the outcome alone. Whichever HTTP route calls broker.respond() records the
   *  channel here FIRST; the continuation reads it back once, then clears it. */
  export class ResolutionChannelTracker {
    private readonly channels = new Map<string, 'ui' | 'external'>();
    record(approvalId: string, channel: 'ui' | 'external'): void {
      this.channels.set(approvalId, channel);
    }
    take(approvalId: string): 'ui' | 'external' | undefined {
      const channel = this.channels.get(approvalId);
      this.channels.delete(approvalId);
      return channel;
    }
  }

  /** New this session (explicit user directive, closing an advisory finding): a short-lived,
   *  single-use secret, independent of the broker's own callbackToken, proving the caller resolving
   *  an approval is the same party that made the original /apply request -- narrows the
   *  network-reachability-only gap the token-custody fix above otherwise leaves open, without
   *  building session-based auth. See "Architecture Decision -- UI confirmation-code safeguard". */
  export class ConfirmationCodeStore {
    private readonly codes = new Map<string, string>(); // approvalId -> confirmationCode
    issue(approvalId: string): string {
      const code = crypto.randomBytes(32).toString('hex'); // same entropy as callbackToken
      this.codes.set(approvalId, code);
      return code;
    }
    /** Deliberately NOT the same shape as take() above: deletes ONLY on a genuine match. A wrong
     *  guess must not consume the real code, or one unauthenticated wrong guess could permanently
     *  lock the legitimate requester out of their own pending approval -- see the Architecture
     *  Decision section for why this is safe without an attempt limit (entropy alone). */
    consumeIfValid(approvalId: string, provided: string | undefined): boolean {
      const stored = this.codes.get(approvalId);
      if (!stored || !provided) return false;
      const a = Buffer.from(stored, 'utf8');
      const b = Buffer.from(provided, 'utf8');
      const matches = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (matches) this.codes.delete(approvalId);
      return matches;
    }
  }
  ```
- Create `packages/orchestrator/src/remediation/custody-store.spec.ts`: `CustodyCapturingNotificationSink`
  — `notify()` forwards the exact unmodified request to `inner.notify()`; `take()` returns the
  captured token once, then `undefined` on a second call for the same `approvalId`; an
  `approvalId` that was never notified returns `undefined` from `take()` without throwing.
  `ResolutionChannelTracker` — `record()` then `take()` returns the recorded channel once, then
  `undefined` on a second call; `take()` on an unrecorded `approvalId` returns `undefined`.
  **New this session:** `ConfirmationCodeStore` — `issue()` returns a string of the expected length
  (64 hex chars = 32 bytes); `consumeIfValid()` with the correct code returns `true` and a SECOND
  call with the same correct code now returns `false` (consumed); `consumeIfValid()` with a WRONG
  code returns `false` **and a subsequent call with the CORRECT code still returns `true`** — the
  direct unit proof that a wrong guess does not consume the real code; `consumeIfValid()` for an
  `approvalId` that was never issued a code returns `false` without throwing; `consumeIfValid()`
  with `provided: undefined` returns `false` without throwing.
- Create `packages/orchestrator/src/remediation/approval-flow.ts`: the core state machine.
  ```ts
  export async function handleApplyRequest(
    verdict: Verdict,
    deps: {
      broker: ApprovalBroker; auditAppender: AuditAppender; rbac: RbacAuthorizationV1Api;
      now: () => string; resolutionChannels: ResolutionChannelTracker;
      confirmationCodes: ConfirmationCodeStore; // new this session
    },
  ): Promise<{ approvalId: string; confirmationCode: string }> {
    if (!verdict.remediationAction) throw new Error('verdict has no remediationAction');
    const approvalId = crypto.randomUUID();
    // New this session: issued at the same instant as approvalId, returned ONLY in this function's
    // own return value (i.e. only in the original /apply response) -- see Architecture Decision.
    const confirmationCode = deps.confirmationCodes.issue(approvalId);
    const requestedAt = deps.now();
    await safeAppend(deps.auditAppender, { type: 'requested', approvalId, verdictId: verdict.id, action: verdict.remediationAction, timestamp: requestedAt });
    const timeoutMs = 15 * 60_000; // 15 minutes — Recommended Default, matches an on-call-realistic window
    deps.broker.request(
      { id: approvalId, decision: { tool: 'remediation.delete_resource', args: { ...verdict.remediationAction } }, timeoutMs },
      new Date(Date.parse(requestedAt) + timeoutMs).toISOString(),
    ).then(async (outcome) => {
      const resolvedAt = outcome.at;
      // New this pass: read back which surface resolved it (undefined for a real timeout — no
      // HTTP route ever called record() in that case).
      const channel = outcome.timedOut ? undefined : deps.resolutionChannels.take(approvalId);
      await safeAppend(deps.auditAppender, {
        type: outcome.timedOut ? 'timed_out' : outcome.outcome === 'approve' ? 'approved' : 'rejected',
        approvalId, verdictId: verdict.id, action: verdict.remediationAction!, timestamp: resolvedAt, by: outcome.by, channel,
      });
      if (outcome.outcome !== 'approve') return;
      await safeAppend(deps.auditAppender, { type: 'executed', approvalId, verdictId: verdict.id, action: verdict.remediationAction!, timestamp: deps.now() });
      const result = await executeDeleteResource(deps.rbac, verdict.remediationAction!);
      await safeAppend(deps.auditAppender, {
        type: 'outcome', approvalId, verdictId: verdict.id, action: verdict.remediationAction!, timestamp: deps.now(),
        outcome: result.ok ? 'success' : 'failure', errorMessage: result.error,
      });
    }).catch((err) => console.error(`[remediation] approval flow for ${approvalId} failed:`, err));
    return { approvalId, confirmationCode };
  }
  ```
  (`safeAppend()` is a small local helper wrapping `appendApprovalEvent()` in try/catch +
  `console.error`, per the audit-client's own non-fatal convention above.)
- Create `packages/orchestrator/src/remediation/http-server.ts`: plain `node:http` server —
  `POST /apply` (body `{verdict}`) → calls `handleApplyRequest()`, responds `202
  {approvalId, confirmationCode}` (**response shape widened this session** — was `{approvalId}` —
  or `400` if `remediationAction` absent); `POST /approvals/:id/respond` (body
  `{callbackToken, outcome, by}`, unchanged — the Slack/webhook, token-bearing path) →
  `resolutionChannels.record(id, 'external')`, then
  `broker.respond(id, callbackToken, outcome, by, nowIso())` — `200 {accepted}` on `true`, `409
  {error:'already_resolved_or_unknown'}` on `false` (**revised: was `200` unconditionally in the
  original draft — a `false` return means the id was unknown, already resolved, or the token was
  wrong, and must not be reported as success**). **Originally added to fix a blocking finding, route
  renamed and body widened this session to fix an advisory finding (see Durable Decisions 9/10):**
  `POST /apply/:approvalId/resolve` (renamed from `/confirm`; body `{outcome, by, confirmationCode}`,
  **still no `callbackToken`** — the UI's token-free path) → `400` if `outcome` is not
  `'approve'`/`'reject'`; **else, FIRST (new this session), before touching the custody store or
  broker at all:** `confirmationCodes.consumeIfValid(approvalId, confirmationCode)` — `403
  {error:'invalid_confirmation_code'}` if `false` (covers a missing, wrong, or already-consumed
  code — deliberately one undifferentiated failure status, not three, since distinguishing them
  would leak information to an unauthenticated caller with no benefit to the legitimate one, who
  always holds exactly one correct, not-yet-used code); else (code validated) `custodySink.take(approvalId)` —
  `404 {error:'no_pending_approval'}` if `undefined` (no such approval was ever notified, or it
  was already resolved and its custody entry already consumed); else
  `resolutionChannels.record(approvalId, 'ui')`, then `broker.respond(approvalId, token, outcome,
  by ?? 'control-room-ui', nowIso())` — `200 {accepted}` on `true`, `409
  {error:'already_resolved_or_unknown'}` on `false` (the custody token was found but the broker's
  own `pending` entry was already gone — e.g. a race with a Slack click that resolved it a moment
  earlier; the custody entry is still consumed either way, per `take()`'s own contract above).
- Create `packages/orchestrator/src/remediation/main.ts`: entrypoint — constructs
  `createRemediationKubeClients()`, `RemoteAuditAppender` (base URL from
  `ORBITAL_ORCHESTRATOR_INTERNAL_BASE_URL`), a fan-out `NotificationSink` (Slack sink if
  `ORBITAL_SLACK_WEBHOOK_URL` set, generic `WebhookNotificationSink` if
  `ORBITAL_APPROVAL_WEBHOOK_URL` set — `Promise.allSettled` fan-out per Recommended Defaults),
  **wraps that fan-out sink in `new CustodyCapturingNotificationSink(fanOutSink)` (new this pass)
  and passes the WRAPPER, not the raw fan-out sink, into `new
  InMemoryApprovalBroker(custodySink)`** — this is the one load-bearing wiring change that makes
  token custody exist at all; constructs one shared `new ResolutionChannelTracker()`; **constructs
  one shared `new ConfirmationCodeStore()` (new this session)**; passes `custodySink`,
  `resolutionChannels`, AND `confirmationCodes` into `http-server.ts`'s constructor alongside the
  broker (and `confirmationCodes` into the deps object `handleApplyRequest()` receives), starts
  `http-server.ts` on `ORBITAL_REMEDIATION_PORT` (default `8090`).
- Modify `packages/orchestrator/src/main.ts`: add a new, tiny internal HTTP listener (plain
  `node:http`, bound to `ORBITAL_INTERNAL_AUDIT_PORT`, default `9091`) exposing
  `POST /internal/audit-events` — validates `body.tool` starts with `remediation.` (reject
  anything else with `400`, defense-in-depth per this plan's own reasoning even though the caller
  is a narrowly-RBAC'd, NetworkPolicy-restricted pod), then calls the SAME `store.append(body)`
  the scheduler loop already uses (the one, already-constructed `JsonlAuditStore` instance —
  `store` is already in scope in `main()`). Wire this listener's construction right after `const
  store = new JsonlAuditStore(...)`.
- **Modify `packages/orchestrator/tsup.config.ts`**: change `entry: ['src/index.ts', 'src/main.ts']`
  to `entry: ['src/index.ts', 'src/main.ts', 'src/remediation/main.ts']` — tsup's array-form entry
  preserves each file's directory path relative to `src/` in `dist/`, so this produces
  `dist/remediation/main.js` alongside the existing `dist/index.js`/`dist/main.js`. Without this
  change, `pnpm -F @orbital/orchestrator build` silently never emits the new entrypoint and Phase
  5's Deployment `command` (`node packages/orchestrator/dist/remediation/main.js`) would fail to
  start. Verify with `pnpm -F @orbital/orchestrator build && ls packages/orchestrator/dist/remediation/main.js`
  before Phase 5 begins.
- Create specs: `execute-delete-resource.spec.ts` (get-404→ok, get-error→fail, get-ok+delete-ok→ok,
  get-ok+delete-error→fail, both resourceKind variants), `approval-flow.spec.ts` (approve→executed
  path calls `executeDeleteResource` once; reject→never calls it; timeout→never calls it; a
  fake broker+fake auditAppender+fake rbac client are constructed inline, mirroring
  `orchestrator/src/test-helpers.ts`'s existing fake-construction style; **new this pass:** a fake
  `ResolutionChannelTracker` pre-loaded via `record(approvalId, 'ui')` before the fake broker
  resolves the approval — asserts the resulting `approved`/`rejected` audit event's `channel`
  field equals `'ui'`; a timeout resolution asserts `channel` is `undefined` and
  `resolutionChannels.take()` is never called), `http-server.spec.ts`
  (apply → 202 with `{approvalId, confirmationCode}` — **new this session, asserts both fields
  present, `confirmationCode` a 64-char hex string**; apply with no remediationAction → 400;
  respond → calls `broker.respond` with the exact body fields and `200` on `true`/`409` on
  `false`; **originally added to fix a blocking finding, revised this session for the
  confirmation-code gate:** `POST /apply/:approvalId/resolve` (renamed from `/confirm`) with the
  CORRECT `confirmationCode` (captured from the preceding `/apply` response) and a captured custody
  token → calls `broker.respond()` with the custody-held token (never the raw request body, which
  has no `callbackToken`) and `200`; **new this session:** the SAME route called with a WRONG
  `confirmationCode` → `403 {error:'invalid_confirmation_code'}`, AND `broker.respond()` is never
  called, AND a subsequent call with the CORRECT `confirmationCode` still succeeds with `200` —
  the direct unit proof that a wrong guess does not lock out the legitimate follow-up call; the
  same route called with NO `confirmationCode` in the body → `403`, `broker.respond()` never
  called; **revised this session (ordering changed by the new confirmation-code gate running
  first):** the route called TWICE in a row with the SAME, now-already-consumed correct
  `confirmationCode` → the second call now gets `403 {error:'invalid_confirmation_code'}` (the code
  was already consumed by the first successful call), NOT the previously-documented `404` — the
  underlying custody-token idempotency this test previously proved is still covered by a separate,
  synthetic case: call `custodySink.take(approvalId)` directly first (simulating an external race,
  e.g. resolved via Slack a moment earlier) while the `confirmationCode` is still valid, then call
  `/resolve` with that still-valid code → asserts the confirmation-code check passes (and the code
  IS consumed by this attempt, proving it's still checked/consumed even on this path) but the
  route then returns `404 {error:'no_pending_approval'}` since the custody token was already gone;
  the route called for an `approvalId` that was never notified (no code ever issued for it either)
  → `403` (confirmation-code check fails first, before the custody/404 check is ever reached); an
  invalid `outcome` value → `400` without touching the confirmation-code or custody store at all),
  `slack-notification-sink.spec.ts` (renders the
  expected escaped text + confirm link), and a new `packages/orchestrator/src/main.spec.ts`
  addition (or new file) asserting the internal audit-append listener rejects a non-`remediation.*`
  `tool` with `400` and never calls `store.append()` for it.

**Dependencies:** Phase 1 (`hitl` types/broker), Phase 2 (`RemediationAction`, `appendApprovalEvent`,
`ApprovalLifecycleEvent.channel`).
**Allowed scope:** `packages/orchestrator/src/remediation/*`, `packages/orchestrator/src/main.ts`
(additive listener only), `packages/orchestrator/src/delivery/slack.ts` (export
`escapeSlackText`, no behavior change), `packages/orchestrator/package.json`,
`packages/orchestrator/tsup.config.ts` (add the new entrypoint),
`docs/decisions/0003-kubernetes-client.md` (addendum only).
**Out-of-scope drift:** do not touch `run.ts`'s existing scheduler/fan-out loop or any orbit
package.
**Expected artifacts:** the 8 new `remediation/` files (`kube-client.ts`,
`execute-delete-resource.ts`, `audit-client.ts`, `slack-notification-sink.ts`, `custody-store.ts`,
`approval-flow.ts`, `http-server.ts`, `main.ts`) + specs, `main.ts`'s new listener + its test, the
updated `tsup.config.ts`, the 0003 addendum.
**Required checks:** `pnpm -F @orbital/orchestrator typecheck && pnpm -F @orbital/orchestrator test`.
**Checkpoint type:** `[CHECKPOINT]` (human_verify, non-blocking, BUILD-time only) — confirm the
chosen 15-minute approval timeout and 8090/9091 port numbers don't collide with an operator's own
convention before Phase 5 hardcodes them into `values.yaml` defaults (both are trivially
overridable env vars/values, low-cost to change later — flagged, not blocking BUILD start).
**Exit criteria:** all new specs pass; `pnpm -F @orbital/orchestrator build` succeeds with 2
distinct entrypoints (`dist/main.js`, `dist/remediation/main.js`).

---

### Phase 5 — Helm chart: `remediation-executor` Deployment, RBAC, NetworkPolicy (strategy: incremental)
**Objective:** Deploy Phase 4's code as a genuinely separate Pod/ServiceAccount, wire the internal
audit-append callback path with NetworkPolicy-scoped ingress.
**Unchanged by this pass's token-custody redesign:** the new `POST /apply/:approvalId/resolve`
route (Phase 4) lives on the SAME `remediation-executor` container, port, and Service this phase
already creates. It is reached the same way the existing `/apply` and `/approvals/:id/respond`
routes are — from `server`'s Pod only, via the `remediation-networkpolicy.yaml` ingress rule below
(`from: [{podSelector: {app: orchestrator}}]`, unchanged). No new Service, Deployment, RBAC rule,
or NetworkPolicy rule is required for this fix; the fix is entirely within the code Phase 4
already deploys. **Re-confirmed this session for the `confirmationCode` safeguard specifically:**
the safeguard only widens the `/apply` response body and the `/resolve` request body — it adds no
new port, route, or process, so this phase remains genuinely untouched, per this task's own
instruction not to touch Phase 5 unless truly forced.
**Files:**
- Create `charts/orbital/templates/remediation-serviceaccount.yaml`: `ServiceAccount
  orbital-remediation`.
- Create `charts/orbital/templates/remediation-role.yaml`: `Role orbital-remediation` in
  `{{ include "orbital.watchNamespace" . }}`, rules: `apiGroups:
  ["rbac.authorization.k8s.io"], resources: ["rolebindings"], verbs: ["get", "delete"]`.
- Create `charts/orbital/templates/remediation-clusterrole.yaml`: `ClusterRole
  {{.Release.Name}}-orbital-remediation-cluster`, rules: `apiGroups:
  ["rbac.authorization.k8s.io"], resources: ["clusterrolebindings"], verbs: ["get", "delete"]`.
- Create `charts/orbital/templates/remediation-rolebinding.yaml` /
  `remediation-clusterrolebinding.yaml`: bind the above to `ServiceAccount orbital-remediation`
  (mirror `rolebinding.yaml`/`clusterrolebinding.yaml`'s exact structure).
- Create `charts/orbital/templates/remediation-deployment.yaml`: `Deployment remediation-executor`,
  1 replica, `serviceAccountName: orbital-remediation`, container `command: ["node",
  "packages/orchestrator/dist/remediation/main.js"]`, env: `ORBITAL_REMEDIATION_PORT`,
  `ORBITAL_ORCHESTRATOR_INTERNAL_BASE_URL` (`http://orbital-orchestrator-internal:{{
  .Values.orchestrator.internalAuditPort }}`), `ORBITAL_SLACK_WEBHOOK_URL` /
  `ORBITAL_APPROVAL_WEBHOOK_URL` / `ORBITAL_UI_BASE_URL` (reuse `.Values.delivery.slack.webhookUrl`
  /`.uiBaseUrl` + a new `.Values.delivery.approvalWebhookUrl`), `containerPort:
  {{.Values.remediation.port}}`; no volumes (no local evidence-log access needed at all).
- Create `charts/orbital/templates/remediation-service.yaml`: `Service
  orbital-remediation-internal`, `selector: {app: remediation-executor}`, `port:
  {{.Values.remediation.port}}`.
- Create `charts/orbital/templates/orchestrator-internal-service.yaml`: `Service
  orbital-orchestrator-internal`, `selector: {app: orchestrator}`, `port:
  {{.Values.orchestrator.internalAuditPort}}` — the new audit-append endpoint's Service.
- Modify `charts/orbital/templates/deployment.yaml`:
  - Add `ORBITAL_INTERNAL_AUDIT_PORT: "{{.Values.orchestrator.internalAuditPort}}"` env var to the
    `orchestrator` container (no new container, no new volume — this reuses the existing
    `orchestrator` container's own process, matching Phase 4's design).
  - **Add `ORBITAL_REMEDIATION_BASE_URL: "http://orbital-remediation-internal:{{.Values.remediation.port}}"`
    env var to the `server` container** (the container Phase 6's `apply.controller.ts`/
    `approvals.controller.ts` run in — without this, `process.env.ORBITAL_REMEDIATION_BASE_URL`
    is `undefined` in the deployed pod and Phase 6's proxy calls have nothing to call).
- Modify `charts/orbital/templates/networkpolicy.yaml`:
  - **Add a new egress rule to the EXISTING `orchestrator-egress` policy** (the policy governing
    the Pod both `orchestrator` and `server` containers share): `to: [{podSelector: {matchLabels:
    {app: remediation-executor}}}]`, `ports: [{protocol: TCP, port: {{.Values.remediation.port}}}]`
    — without this, `server`'s new proxy calls to `orbital-remediation-internal` are silently
    dropped by this policy on any CNI that actually enforces `NetworkPolicy` (vanilla `kind`'s
    default CNI does not, which is exactly why this must be caught here at plan-review time, not
    assumed safe because Phase 8's live-cluster proof would not surface it).
  - Also add this same policy's own new INGRESS policyType + rule (needed because Phase 5 also
    adds `orbital-orchestrator-internal`, reachable FROM `remediation-executor` — see below):
    `policyTypes: ["Egress", "Ingress"]`, ingress `from: [{podSelector: {matchLabels: {app:
    remediation-executor}}}]`, `ports: [{protocol: TCP, port: {{.Values.orchestrator.internalAuditPort}}}]`.
  - Create a SECOND, new policy file `remediation-networkpolicy.yaml` (one-concern-per-file,
    matching the existing single-policy-per-file convention): egress from `podSelector: {app:
    remediation-executor}` — DNS (reuse `.Values.network.dns.*`), K8s API server (reuse
    `.Values.network.kubernetesServiceCIDR`) — **no** model-endpoint egress rules (this Pod never
    calls an LLM). Ingress to `remediation-executor`, port `{{.Values.remediation.port}}`, from
    `podSelector: {app: orchestrator}` only (i.e., only `server`'s own Pod may call it).
- Modify `charts/orbital/values.yaml`: add `remediation: { port: 8090, resources: {...} }`,
  `orchestrator.internalAuditPort: 9091`, `delivery.approvalWebhookUrl: ""`.

**Dependencies:** Phase 4's built artifacts/entrypoints/env-var names.
**Allowed scope:** `charts/orbital/templates/*`, `charts/orbital/values.yaml`.
**Out-of-scope drift:** do not modify the existing `orbit-workloads` ServiceAccount/Role/ClusterRole
or the existing egress rules for the model endpoints.
**Expected artifacts:** 9 new template files (`remediation-serviceaccount`, `remediation-role`,
`remediation-clusterrole`, `remediation-rolebinding`, `remediation-clusterrolebinding`,
`remediation-deployment`, `remediation-service`, `orchestrator-internal-service`,
`remediation-networkpolicy`) + 3 modified existing files (`deployment.yaml` gains 2 env vars,
`networkpolicy.yaml` gains 1 new egress rule + 1 new ingress policyType/rule on the existing
policy, `values.yaml` gains the new config keys).
**Required checks:** `helm lint charts/orbital`; `helm template charts/orbital | kubeconform
-strict -summary` (mirrors `plan_v1.md` Phase 4's own accept-line command shape).
**Checkpoint type:** none (mechanical, additive Helm authoring against an already-resolved
architecture).
**Exit criteria:** `helm lint` and the `kubeconform` check both exit 0; `helm template
charts/orbital | grep -c "kind: ServiceAccount"` reports 2 (the existing `orbit-workloads` +
new `orbital-remediation`).

---

### Phase 6 — `server` API surface: apply + approval-respond proxy (strategy: incremental)
**Objective:** `server` proxies the UI's "Apply" click, the UI's own token-free approve/reject
click, and a human's Slack/webhook token-bearing approval-response click into
`remediation-executor`, and relays approval-lifecycle events over the existing SSE channel.
**Files:**
- Modify `packages/server/src/verdict-store.service.ts`: in `poll()`'s per-entry loop, alongside
  the existing `if (entry.tool !== 'verdict.append') continue;` branch, add a parallel check:
  `const approvalEvent = parseApprovalEventFromEntry(entry); if (approvalEvent) { for (const
  listener of this.listeners) listener({ type: 'remediation-status', event: approvalEvent }); }`
  (import `parseApprovalEventFromEntry` from `@orbital/core`). Add `'remediation-status'` to the
  `VerdictStoreEvent` union type.
- Modify `packages/server/src/events/events.controller.ts`: relay the new event type. **Exact
  placement, confirmed against the real file this pass (fixes a minor fresh-review finding):** the
  existing chain in `stream()`'s `subscribe()` callback is
  `if (event.type === 'verdict') ... else if (event.type === 'orbit-status') ... else if
  (event.type === 'orchestrator-health') ... else { subscriber.error(...) }` — the final,
  catch-all `else` today treats ANY unmatched event type as a stream-ending error (Nest's SSE
  handling calls `subscriber.error()`, which closes the HTTP response). The new
  `remediation-status` branch **must** be added as another `else if`, positioned anywhere among
  the existing `else if`s but strictly **before** that final catch-all `else` — e.g.:
  `else if (event.type === 'remediation-status') subscriber.next({ type: 'remediation-status',
  data: event.event });`. Getting this wrong (e.g. appending it after the catch-all, or as a
  sibling `if` outside the chain) would make every `remediation-status` event kill the SSE
  connection instead of being relayed — verify with a fresh read of the file's exact current
  chain before editing, don't assume the ordering above is still exactly this after Phases 1-5
  land (it shouldn't change, but confirm).
- Create `packages/server/src/verdicts/apply.controller.ts` (or extend
  `verdicts.controller.ts`): `POST /api/verdicts/:id/apply` — `store.getById(id)` (404 if
  missing), `400` if `!verdict.remediationAction`, else `fetch(`${process.env.ORBITAL_REMEDIATION_BASE_URL}/apply`,
  {method:'POST', body: JSON.stringify({verdict})})` and relay its status/body verbatim (matches
  `deliverToSlack`/`deliverToWebhook`'s `AbortSignal.timeout(...)` pattern — use a short, e.g.
  5s, timeout here too, since this call only needs to enqueue the fire-and-forget flow, not await
  its resolution). **Originally added to fix a blocking finding; body widened this session to fix
  an advisory finding (Durable Decision 9):** add
  `POST /api/verdicts/:id/apply/respond` (body `{approvalId, outcome, by?, confirmationCode}`) —
  `store.getById(id)` (404 if missing), `400` if `!verdict.remediationAction`, `outcome` not
  `'approve'`/`'reject'`, **or `confirmationCode` missing/not a non-empty string (new this
  session — a structural presence check only; the actual value comparison happens downstream in
  `remediation-executor`, this controller never inspects or logs its content, just relays it)**,
  else proxies to `${ORBITAL_REMEDIATION_BASE_URL}/apply/${approvalId}/resolve` with
  `{outcome, by, confirmationCode}` (**never a `callbackToken`** — this endpoint exists precisely
  so the browser never needs one; see the "Architecture Decision — UI approve/reject without
  Slack/webhook" and "Architecture Decision — UI confirmation-code safeguard" sections above) and
  relays the response status verbatim (`200`/`403`/`404`/`409` from Phase 4's resolve route —
  **`403` newly added to the verbatim-relay set this session** — no status translation).
- Create `packages/server/src/approvals/approvals.controller.ts`: `GET
  /api/approvals/:id/confirm?token=...` — renders a minimal, static HTML confirmation page
  (verdict id + action summary + two `<form method="POST">` buttons posting to
  `/api/approvals/:id/respond` with the token and `outcome` fixed per-button — this is the "human
  clicks a real button, not a bare GET" safety property named in Durable Decision 5's reasoning);
  `POST /api/approvals/:id/respond` (body `{token, outcome}`) → proxies to
  `${ORBITAL_REMEDIATION_BASE_URL}/approvals/:id/respond` with `{callbackToken: token, outcome, by:
  'external-approver'}`, relays the response status verbatim (`200`/`409`, unchanged from Phase
  4's revised respond route above — this controller was already only a proxy, no change to its
  own logic beyond passing through whatever status Phase 4 now returns).
- Modify `packages/server/src/app.module.ts`: register the 2 new controllers; the
  `ServeStaticModule.forRoot({exclude:...})` list gains `/api/{*splat}` already covers the new
  `/api/*` routes (no change needed there — confirm, don't assume).
- Create specs: `apply.controller.spec.ts` (200 relay — **new this session: asserts the relayed
  body contains BOTH `approvalId` and `confirmationCode`**, 404 verdict missing, 400 no
  remediationAction; **originally added to fix a blocking finding:** `/apply/respond` — 200 relay
  on approve, 200 relay on reject, 404 verdict missing, 400 invalid `outcome`, 409 relayed verbatim
  when `remediation-executor` returns 409, and the proxied request body is asserted to contain NO
  `token`/`callbackToken` field at all; **new this session:** 400 when `confirmationCode` is
  missing from the request body (never reaches the proxy `fetch` at all), 403 relayed verbatim when
  `remediation-executor` returns 403, and the proxied request body IS asserted to contain the
  supplied `confirmationCode` unchanged), `approvals.controller.spec.ts` (confirm page renders both
  buttons with the token embedded; respond proxies with the exact body shape; **new this pass:**
  409 from `remediation-executor` is relayed as 409, not swallowed into 200), extend
  `verdict-store.service.spec.ts` (if it exists — check first) for the new `remediation-status`
  emission path, and extend `events.controller.spec.ts` (if it exists — check first; create if
  not) asserting a `remediation-status` event reaches `subscriber.next()` (not
  `subscriber.error()`) — this is the direct regression proof for the minor finding above.

**Dependencies:** Phase 4 (the API it calls, including the new confirm route), Phase 2
(`parseApprovalEventFromEntry`, `remediationAction`).
**Allowed scope:** `packages/server/src/*` only.
**Out-of-scope drift:** do not touch `VerdictStoreService`'s existing read-only
`JsonlAuditStore({readOnly:true})` construction — this phase adds observation of new entry types,
never a write path.
**Expected artifacts:** 2 new controllers + specs (one gains a new route), extended
`verdict-store.service.ts`/`events.controller.ts` (+ its spec, new or extended).
**Required checks:** `pnpm -F @orbital/server typecheck && pnpm -F @orbital/server test`.
**Checkpoint type:** none.
**Exit criteria:** all new specs pass; a manual `curl -X POST
http://localhost:3000/api/verdicts/VRD-x/apply` against a running dev instance with a
`remediationAction`-bearing verdict returns `202` with `{approvalId, confirmationCode}` (**widened
this session, was `{approvalId}`** — used again, for real, in Phase 8); a subsequent manual
`curl -X POST http://localhost:3000/api/verdicts/VRD-x/apply/respond -d
'{"approvalId":"...","outcome":"approve","confirmationCode":"..."}'` (using the `confirmationCode`
from the prior response — **new this session**) against the same dev instance returns `200` **with
no `callbackToken` supplied anywhere in the request** — the direct manual proof that the original
blocking finding's fix still works end-to-end at the API layer, now gated by the confirmation code
(used again, for real, in Phase 8); a repeat of the same curl with an intentionally wrong
`confirmationCode` returns `403` (used again, for real, as Phase 8's new Scenario 7).

---

### Phase 7 — UI: "Apply" action + Approve/Reject on `VerdictDetail` (strategy: incremental)
**Objective:** A human can trigger the approval lifecycle from the control room AND actually
resolve it (approve or reject) from the control room too, without Slack/webhook being configured
at all — this phase is the literal UI-side fix for the blocking finding. **This session, the UI
also carries the new `confirmationCode` end-to-end (Durable Decision 9)** — the concrete client-side
half of the confirmation-code safeguard.
**Files:**
- Modify `packages/ui/src/api-client.ts`: add `applyVerdict(id): Promise<{approvalId: string;
  confirmationCode: string} | undefined>` (**return type widened this session, was
  `{approvalId:string}`** — POST, mirrors `fetchVerdictById`'s `undefined`-on-`!ok` convention) and
  `respondToApproval(id, token, outcome)` (unchanged — still used by nothing in THIS UI; it
  remains dead code from the UI's own perspective, kept only because it mirrors the Slack-path
  request shape for potential future reuse — not a redundant addition, since the UI's own
  resolution path below is deliberately token-free and calls a DIFFERENT function). **Originally
  added to fix a blocking finding; signature widened this session to fix an advisory finding
  (Durable Decision 9):** add
  `respondToApplyApproval(verdictId: string, approvalId: string, outcome: 'approve'|'reject',
  confirmationCode: string): Promise<{accepted: true} | {error: string} | undefined>` — `POST
  /api/verdicts/${verdictId}/apply/respond` with body `{approvalId, outcome, confirmationCode}`
  (still no `callbackToken` — mirrors `applyVerdict`'s own `undefined`-on-network-failure
  convention; on a non-2xx JSON body, returns `{error: body.error}` so the UI can distinguish
  "already resolved" (409) from an invalid/stale code (403) from a hard failure).
- Modify `packages/ui/src/screens/VerdictDetail.tsx`:
  - Replace the literal sentence `"Orbital is read-only and does not act on its own. Nothing
    below is applied until you apply it."` with a conditional: when `verdict.remediationAction`
    is present, render `"Orbital can apply this recommendation directly, once you approve it
    below."`; when absent, keep the existing sentence verbatim (still true for every
    verdict without a constructed action).
  - Add a new `<section aria-label="apply">` (only rendered when `remediationAction` is present)
    showing the action summary (`Delete ${resourceKind} ${name}${namespace ? ' in ' + namespace :
    ''}`) and an "Apply" button. Clicking it: confirmation modal (`"This will delete
    ${resourceKind} ${name}. This cannot be undone from here. Continue?"`), on confirm calls
    `applyVerdict(verdict.id)`, stores the returned `approvalId` **AND `confirmationCode` (new this
    session — see the dedicated state note below) in local state**, sets local state to
    `'pending'`.
  - **New this session (Durable Decision 9):** `confirmationCode` is held in plain React component
    state (`useState<string | undefined>`), set once alongside `approvalId` from `applyVerdict()`'s
    response, and read back by the Approve/Reject handlers below. It is deliberately **not**
    persisted to `localStorage`/`sessionStorage`/a URL param, since this is a single-page,
    synchronous flow (Apply, then Approve/Reject, within one open tab) — see the "UI-side storage
    of the code" subsection of "Architecture Decision — UI confirmation-code safeguard" for the
    full justification (component state is the smallest-necessary, least-persistent place to hold
    a bearer-style secret whose only legitimate use is within this same page session; a reload
    losing it is an accepted, explicitly-stated limitation, not a bug — the pending approval still
    resolves via Slack/webhook if configured, or times out fail-closed).
  - **Originally added to fix a blocking finding (missing Reject affordance, and no way to
    approve without Slack/webhook):** while local state is `'pending'`, render two buttons,
    "Approve" and "Reject", in the same `<section aria-label="apply">`, alongside explanatory text
    `"Awaiting approval — resolve it here, or via Slack/webhook if configured."` (truthful either
    way: this sentence holds whether or not Slack/webhook is configured, unlike the original
    draft's implicit assumption that Slack/webhook was the only real path). Clicking "Approve"
    calls `respondToApplyApproval(verdict.id, approvalId, 'approve', confirmationCode)` (**4th
    argument new this session**); clicking "Reject" calls the same function with `'reject'` (same
    `confirmationCode`). **New this session:** if `confirmationCode` is somehow undefined in state
    when a click happens (defensive only — should not occur within one uninterrupted page session;
    the natural cause would be a reload between Apply and Approve/Reject, which per the state note
    above already hides the Approve/Reject buttons entirely, since `approvalId`/`confirmationCode`
    both reset to `undefined` on reload along with the rest of the component's local state), the
    click handler does not call `respondToApplyApproval()` at all — both buttons disable themselves
    immediately on click (avoid a double-submit race against the SSE-driven state update below) and
    re-enable only if the call returns an `{error}` shape (e.g. re-clickable after a transient
    network failure; NOT re-enabled after a `409 already_resolved_or_unknown` — that means the SSE
    update finishing the transition is imminent, if it hasn't already, and re-showing live buttons
    would invite a confusing second click on an already-dead approval; **also NOT re-enabled after
    a `403 invalid_confirmation_code`, new this session — a stale/incorrect code will fail exactly
    the same way on any retry, so re-showing the buttons would only invite a guaranteed-repeat
    failure with no path to success**).
  - Subscribe to the EXISTING SSE `source` (already open in the same `useEffect`) for a new
    `'remediation-status'` event type (`source.addEventListener('remediation-status', ...)`),
    filtering `event.verdictId === id`, updating the Apply section's displayed state
    (`pending`/`approved`/`rejected`/`timed_out`/`executed`/`outcome:success`/`outcome:failure`) —
    once state moves past `'pending'` (i.e. `approved` or `rejected` arrives, from EITHER surface),
    hide the Approve/Reject buttons; this is what makes the UI-vs-Slack race resolve visibly and
    correctly regardless of which surface actually won it.
- Modify `packages/ui/src/screens/verdict-detail.css`: add styles for the new Apply section states
  (reuse existing badge/status color conventions already in this file — do not invent a new color
  system) and for the new Approve/Reject buttons (reuse existing button styles — e.g. whatever
  affirmative/destructive button classes already exist elsewhere in this file; do not invent a new
  button system).
- Create/extend `packages/ui/src/screens/VerdictDetail.spec.tsx`: renders the Apply section only
  when `remediationAction` present; clicking Apply → confirmation modal → confirm → calls
  `applyVerdict`, then renders Approve/Reject buttons; **originally added to fix a blocking
  finding:** clicking "Approve" calls `respondToApplyApproval(id, approvalId, 'approve',
  confirmationCode)` (**new this session: asserts the 4th argument equals the exact
  `confirmationCode` returned by the preceding `applyVerdict()` mock response**); clicking "Reject"
  calls it with `'reject'` (same `confirmationCode`); both buttons disable immediately on click; a
  `409`-shaped `{error}` response leaves the buttons hidden (not re-shown) since an imminent SSE
  update is expected, while a network-failure `undefined` response re-enables them; **new this
  session:** a `403`-shaped `{error: 'invalid_confirmation_code'}` response also leaves the buttons
  hidden (not re-shown), mirroring the `409` case; a `remediation-status` SSE event with `outcome:
  'approve'` hides the Approve/Reject buttons and shows the resolved state; a verdict without
  `remediationAction` shows the original read-only sentence unchanged (regression proof).

**Dependencies:** Phase 6's API contract (including the new `/apply/respond` route).
**Allowed scope:** `packages/ui/src/*` only.
**Out-of-scope drift:** do not touch `OrbitalView.tsx` or any other screen.
**Expected artifacts:** updated `api-client.ts` (new `respondToApplyApproval`), `VerdictDetail.tsx`
(Approve/Reject buttons), `verdict-detail.css`, spec.
**Required checks:** `pnpm -F @orbital/ui typecheck && pnpm -F @orbital/ui test`.
**Checkpoint type:** `[CHECKPOINT]` (human_verify, non-blocking) — the exact confirmation-modal
copy, the Approve/Reject button placement/copy, and button-disable UX are a first draft; a design
pass could restyle without touching the underlying wiring.
**Exit criteria:** all new/extended UI specs pass; `grep -n "Nothing below is applied" packages/ui/src/screens/VerdictDetail.tsx`
only matches inside the conditional (no-`remediationAction`) branch; `grep -n
"respondToApplyApproval" packages/ui/src/screens/VerdictDetail.tsx` matches at least twice (Approve
click handler, Reject click handler) — the direct proof the missing Reject affordance now exists.

---

### Phase 8 — Live-cluster proof (strategy: mvp_first)
**Objective:** Prove approve/reject/timeout all behave correctly against a REAL planted
`cluster-admin-sa` incident on a REAL `kind` cluster — the accept gate for this entire feature.
**Files:**
- Create `evals/src/exit-gate-apply-recommendations.integration.spec.ts`, mirroring
  `exit-gate-phase3.integration.spec.ts`'s exact harness pattern (real `createKubeClients()`,
  `startLocalTriageStub`/`startByoVerdictStub`, `CLUSTER_ADMIN_SA_FIXTURE`, real `kubectl apply -f
  evals/incidents/cluster-admin-sa.yaml` via `beforeAll`/`execSync`).
- Scenario 1 (approve): run the `service-account-cluster-admin` investigation against the real
  cluster → assert `verdict.remediationAction` equals
  `{type:'DeleteResource', resourceKind:'ClusterRoleBinding', name:'suspicious-sa-cluster-admin'}`
  → start a real `remediation-executor` process (`node packages/orchestrator/dist/remediation/main.js`
  via `execSync`/child process, or import `handleApplyRequest`/`http-server.ts` directly in-process
  against the real `rbac` client — prefer the real HTTP surface for a genuine end-to-end proof,
  matching this project's "real integration run over synthetic fixtures" established pattern) →
  call `POST /apply` → immediately call `POST /approvals/:id/respond` with the correct
  `callbackToken` (captured from the `NotificationSink` — inject a test-only in-memory
  `NotificationSink` capturing the token, since a real Slack/webhook endpoint isn't available in
  CI) and `outcome:'approve'` → poll `rbac.readClusterRoleBinding({name:
  'suspicious-sa-cluster-admin'})` and assert it now throws `404` (genuinely deleted).
- Scenario 2 (reject): same setup, `outcome:'reject'` → assert
  `rbac.readClusterRoleBinding(...)` still succeeds (untouched) after a short wait.
- Scenario 3 (timeout): same setup, construct the broker with a short (e.g. 500ms) `timeoutMs`
  override for this test only, never call `/respond` → assert the binding still exists after the
  timeout fires + a short grace period, AND assert an evidence-log entry with `tool:
  'remediation.timed_out'` exists (`JsonlAuditStore.read()` + `parseApprovalEventFromEntry()`).
- **Scenario 4 (originally added to fix the blocking finding — approve via the UI's token-free
  custody path): the direct live proof that a human can approve without Slack/webhook configured at
  all.** Same setup as Scenario 1, but start `remediation-executor` with NO `NotificationSink`
  wired to any real Slack/webhook URL (both env vars unset — the exact "fresh install" condition
  the blocking finding described) → call `POST /apply`, capturing BOTH `approvalId` AND
  `confirmationCode` from its response (**new this session — the response now carries both**) →
  **never call `/approvals/:id/respond` at all, and never read the `callbackToken` from
  anywhere** → instead call `POST /apply/:approvalId/resolve` (renamed from `/confirm` this
  session) with body `{outcome:'approve', confirmationCode}` (**`confirmationCode` new this
  session — still no `callbackToken`**) → assert `200` → poll
  `rbac.readClusterRoleBinding(...)` and assert it now throws `404` (genuinely deleted) — proves
  the fix works with the exact configuration (no Slack/webhook) that made the original finding
  blocking. Assert the resulting evidence-log `approved` entry's `channel` field equals `'ui'`
  (`parseApprovalEventFromEntry()` — proves Durable Decision 8's audit visibility actually lands in
  the real chain, not just in a unit-test double).
- **Scenario 5 (originally added to fix the blocking finding — reject via the UI's token-free
  custody path):** same setup as Scenario 4, capture `confirmationCode` from `/apply`'s response,
  call `POST /apply/:approvalId/resolve` with `{outcome:'reject', confirmationCode}` → assert `200`
  → assert `rbac.readClusterRoleBinding(...)` still succeeds (untouched) after a short wait; assert
  the evidence-log `rejected` entry's `channel` field equals `'ui'`.
- **Scenario 6 (originally added to fix the blocking finding — replay/race protection, direct
  proof of the Architecture Decision's replay reasoning; expected status revised this session):**
  repeat Scenario 4's approve call (consuming its `confirmationCode`), then immediately call `POST
  /apply/:approvalId/resolve` a SECOND time for the SAME `approvalId` with `{outcome:'reject',
  confirmationCode}` reusing the SAME (now-already-consumed) code → assert the second call returns
  `403 {error:'invalid_confirmation_code'}` (**revised this session — was `409`; the
  confirmation-code gate now runs first and rejects the replay before the request ever reaches the
  broker-level idempotency check, which is a STRONGER proof of the same claim: the replay is
  refused one layer earlier than before**), and assert the binding is still genuinely deleted (the
  first, successful approve is not undone by the no-op second call) — the direct live proof that
  double-resolution can't happen and a false `200` is never returned for an already-resolved
  approval.
- **Scenario 7 (new this session — explicit user-requested safeguard: negative case for a
  missing/wrong `confirmationCode`, the direct live proof this session's fix works end-to-end).**
  Same setup as Scenario 4 (fresh `kubectl apply` re-plant first) → call `POST /apply`, capturing
  `approvalId` and the real `confirmationCode` → **Case A (missing code):** call `POST
  /apply/:approvalId/resolve` with `{outcome:'approve'}` (no `confirmationCode` field at all) →
  assert `403 {error:'invalid_confirmation_code'}` → poll `rbac.readClusterRoleBinding(...)` and
  assert it STILL EXISTS (untouched) → **Case B (wrong code):** call the same route again with
  `{outcome:'approve', confirmationCode: '<a random 64-hex-char string, deliberately not the real
  one>'}` → assert `403` again → assert the binding STILL EXISTS (untouched) → **Case C (proves no
  lockout — the real code still works after two failed guesses, directly proving the
  `consumeIfValid()` non-destructive-on-mismatch design):** call the same route a third time with
  the REAL `confirmationCode` and `{outcome:'approve'}` → assert `200` → poll
  `rbac.readClusterRoleBinding(...)` and assert it now throws `404` (genuinely deleted) → assert
  the evidence log contains NO `approved`/`executed`/`outcome` entries timestamped before Case C's
  call (i.e. Cases A and B never reached the broker or the execution path at all — only Case C's
  successful attempt produced lifecycle events past `requested`).
- Re-plant the fixture (`kubectl apply -f evals/incidents/cluster-admin-sa.yaml`) between every
  scenario that genuinely deletes the binding (1, 4, 6, 7) and the next scenario (scenario 1
  genuinely deletes the binding — subsequent scenarios need it restored first, and likewise for 4,
  6, and 7).
- Assert, across all 7 scenarios, the full lifecycle event sequence
  (`requested`→resolution→[`executed`→`outcome`] only on approve) appears in the evidence log in
  order via `JsonlAuditStore.read()` + `verifyChain()` (proves the chain itself stays valid —
  critical_path requirement). For Scenario 7, this means asserting the `requested` event exists but
  Cases A/B produce no further lifecycle events for that `approvalId` until Case C's successful
  resolution.

**Dependencies:** Phases 1-7 all built and passing their own unit specs.
**Allowed scope:** `evals/src/*` only (a new integration spec + any small test-only helper it
needs, e.g. a `TestNotificationSink`).
**Out-of-scope drift:** do not modify any production code to make this test pass — a failure here
means a REAL bug in Phases 1-7, not a test-harness gap (this project's own established pattern:
"real infrastructure integration runs reliably surface bugs synthetic-fixture unit tests miss" —
`patterns.md`).
**Required checks:** `kubectl apply -f evals/incidents/cluster-admin-sa.yaml -n orbital-evals`
succeeds; `pnpm -F evals exec vitest run exit-gate-apply-recommendations.integration.spec.ts`
against a real `kind` cluster named `orbital` (matching the existing Phase 3 exit-gate
convention).
**Checkpoint type:** none (AFK — matches this project's established precedent that live-cluster
exit gates are run automatically by the builder/verifier agents, not by a human clicking through
the UI; Phase 3's exit gate was reproduced 5 times automatically with zero human-in-the-loop
steps).
**Exit criteria:** all 7 scenarios pass; `verifyChain()` reports `{valid:true}` after each
scenario; the ClusterRoleBinding's presence/absence matches the scenario's expected outcome in
every case; Scenarios 4-6 prove the fix holds with NO Slack/webhook URL configured — the exact
condition that made the original blocking finding blocking; **Scenario 7 (new this session)**
additionally proves a missing/wrong `confirmationCode` is rejected without touching the cluster
and without permanently locking out the legitimate, correctly-coded follow-up call — the exact
condition the second review's advisory finding, and the user's explicit choice to fix it, required.

---

## Live Verification Strategy
- **Harness manifest:** `evals/src/exit-gate-apply-recommendations.integration.spec.ts` (new),
  reusing `evals/src/exit-gate-phase3.integration.spec.ts`'s existing harness conventions
  (`createKubeClients()`, `startLocalTriageStub`/`startByoVerdictStub`, real `kind` cluster named
  `orbital`, namespace `orbital-evals`).
- **Setup:** `kubectl apply -f evals/incidents/cluster-admin-sa.yaml -n orbital-evals` (re-applied
  between scenarios that destructively consume the fixture).
- **Reset:** re-`kubectl apply` the same manifest restores the deleted `ClusterRoleBinding`
  (declarative, idempotent).
- **Seed:** none beyond the existing fixture YAML — no database, no synthetic data generation.
- **Health:** existing `kubectl wait --for=condition=Ready pod -l app=debug-tools -n
  orbital-evals` pattern already used by `exit-gate-phase3.integration.spec.ts`.
- **First-party boundaries:** the real K8s API server (`kind`), the real
  `packages/orchestrator/dist/remediation/*` code (including the new `CustodyCapturingNotificationSink`,
  `ConfirmationCodeStore`, and `POST /apply/:approvalId/resolve` route — Scenarios 4-7 exercise
  these directly, not through a test double), the real `@orbital/core` hitl broker and evidence
  log. External/stubbed: the local-triage and byo-verdict LLM endpoints (already stubbed
  project-wide for eval determinism); for Scenarios 1-3 (the Slack/webhook-equivalent path) the
  `NotificationSink` is a test-only in-memory capture, since no real Slack/webhook receiver exists
  in CI — explicitly named as a gap, not silently downgraded: a REAL Slack delivery is only proven
  by `deliverToSlack()`'s own existing unit coverage, not by this new integration spec. Scenarios
  4-7 (4-6 originally added, 7 new this session) need **no** `NotificationSink` stub at all — that
  is the entire point of the original fix, and is itself asserted by running those scenarios with
  the real Slack/webhook env vars deliberately unset.
- **Named proof scenarios:** Scenario 1/2/3 (approve/reject/timeout via the token-bearing,
  Slack-equivalent path), Scenario 4/5/6 (originally added — approve/reject/replay via the UI's
  token-free custody path, with no Slack/webhook configured at all), and Scenario 7 (new this
  session — missing/wrong `confirmationCode` is rejected without touching the cluster and without
  locking out the legitimate follow-up call), each with an explicit Given/When/Then already spelled
  out in Phase 8.
- **Stress profile:** not applicable — this feature has no load/throughput requirement (one
  human-gated action at a time).

---

## Acceptance Checks
- `pnpm typecheck && pnpm lint && pnpm test` (full workspace) — exit 0.
- `pnpm -F @orbital/core test`, `-F @orbital/orbit-workloads test`, `-F @orbital/orchestrator
  test`, `-F @orbital/server test`, `-F @orbital/ui test` — each exit 0.
- `helm lint charts/orbital` — exit 0.
- `helm template charts/orbital | kubeconform -strict -summary` — exit 0.
- `pnpm -F evals exec vitest run exit-gate-apply-recommendations.integration.spec.ts` against a
  real `kind` cluster — all 7 scenarios pass (Phase 8), including Scenarios 4-6, which prove the
  UI-only (no Slack/webhook) approve/reject path, and Scenario 7 (new this session), which proves a
  missing/wrong `confirmationCode` is rejected without touching the cluster or locking out a
  legitimate retry.
- `pnpm audit --audit-level=high` — no new high/critical findings vs. the currently-accepted 2
  pre-existing lows.
- `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbital-remediation` shows
  EXACTLY `get`/`delete` on `rolebindings`/`clusterrolebindings`, nothing else (proves the RBAC
  narrowing, mirrors `plan_v1.md` Phase 4's own `can-i --list` accept-line convention).

## Risks And Mitigations

| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| The new internal audit-append endpoint (`/internal/audit-events`) becomes a generic "write anything to the evidence log" hole if the `tool`-prefix validation is ever loosened | 2 | 5 | 10 | Phase 4's spec explicitly asserts non-`remediation.*` payloads are rejected with 400 and never reach `store.append()`; NetworkPolicy additionally restricts reachability to only the `remediation-executor` pod |
| `InMemoryApprovalBroker` state is lost on a `remediation-executor` pod restart mid-approval (in-memory only, no persistence) | 3 | 3 | 9 | Matches the extracted broker's own documented behavior (no persistence claim made anywhere in `hitl`); a lost pending approval simply never resolves and the UI/Slack link goes stale — no false-approve/false-reject occurs either way (fail-closed by omission); flagged as a known MVP limitation, not silently hidden |
| Two matching bindings (RoleBinding AND ClusterRoleBinding both bound to `cluster-admin` for the same subject) silently disables "Apply" for that verdict | 2 | 2 | 4 | Deliberate, documented fail-closed choice (Phase 3); `console.warn` makes it observable; `verdict.remediationAction` simply stays absent, UI shows no Apply section — no incorrect action is ever taken |
| A real Slack/webhook receiver is not available for the live-cluster proof, so Scenario 1-3 use a test-only `NotificationSink` capture instead of a genuine external round trip | 2 | 3 | 6 | Explicitly named in Live Verification Strategy as a first-party/external boundary, not silently downgraded; `deliverToSlack()`'s and `WebhookNotificationSink`'s own existing unit specs remain the coverage for the actual external HTTP call shape |
| `remediation-executor`'s 15-minute default approval timeout may not match a real operator's on-call SLA | 2 | 2 | 4 | Fully configurable (env var), flagged as `[CHECKPOINT]` in Phase 4 for BUILD-time confirmation, non-blocking |
| Adding `remediationAction` as the LAST field of `VerdictSchema` could silently break a consumer that does positional/ordered field assumptions | 1 | 3 | 3 | Zod object schemas are never positional; Phase 2's regression spec explicitly re-parses an existing 3-orbit fixture verdict unchanged to prove this |
| **(Revised this session — was scored 6, now narrowed but not eliminated)** `server` itself still has no application-level auth of any kind (session/API-key); reaching `server` was, until this session, sufficient by itself to fully resolve a pending approval | 2 | 2 | 4 | A second, independent fresh-review pass flagged this as a genuine widening (not just a carried-over limitation) versus the pre-custody-fix state, and the user explicitly chose to add a safeguard rather than accept it as-is. This session's `confirmationCode` (Durable Decision 9) closes the specific "network reachability alone resolves it" gap: resolving now additionally requires the code returned only in the original `/apply` response. `server` reaching every OTHER endpoint (reads, the original `/apply` request itself) remains governed by network-reachability alone, unchanged and still out of scope — full session/API-key auth remains a separate, explicitly deferred future feature |
| **(New this pass)** The custody store (`CustodyCapturingNotificationSink`) is in-memory only, same as the broker's own `pending` map — a `remediation-executor` pod restart loses custody-held tokens for any still-pending approval | 2 | 2 | 4 | Same failure mode and same acceptance rationale as the existing "broker-restart data loss" risk row above (fail-closed by omission — a lost pending approval simply never resolves, no false-approve/false-reject); not a new class of risk, just the same one applied to the new bookkeeping map |
| **(New this session)** The new `ConfirmationCodeStore` is also in-memory only — a `remediation-executor` pod restart loses issued-but-unconsumed confirmation codes for any still-pending approval | 2 | 2 | 4 | Identical failure mode/acceptance rationale to the two risk rows above (fail-closed by omission); the pending approval simply never resolves via the UI path (still resolvable via Slack/webhook if configured, or times out) — no false-approve/false-reject is possible |
| **(New this session)** `VerdictDetail.tsx` holds `confirmationCode` only in component state (not persisted) — a page reload between the Apply click and the Approve/Reject click permanently loses the UI's ability to resolve that specific pending approval from the browser | 2 | 1 | 2 | Explicitly accepted, stated tradeoff (Architecture Decision — UI confirmation-code safeguard, "UI-side storage of the code"): the approval itself is not lost — it still resolves via Slack/webhook if configured, or times out fail-closed after 15 minutes like any other unresolved approval, matching the existing "broker-restart data loss" acceptance rationale |
| **(New this session)** A wrong `confirmationCode` guess does not consume the real code, unlike the custody token's unconditional delete-on-read — an unauthenticated caller could submit unlimited wrong guesses within the approval window | 1 | 2 | 2 | Deliberate design choice, not an oversight (Architecture Decision — UI confirmation-code safeguard): the code has the same entropy as `callbackToken` (32 random bytes), making brute-forcing infeasible within a 15-minute window regardless of attempt count — the same no-rate-limiting trust assumption this codebase already makes for the broker's own token; the alternative (deleting on any read, or rate-limiting) would create a worse, attacker-triggerable denial-of-service lockout against the legitimate requester |

## Success Criteria
- [ ] `pnpm typecheck && pnpm lint && pnpm test` green across the whole workspace.
- [ ] `helm lint`/`kubeconform` green with the 2 new ServiceAccounts/Roles/ClusterRoles/Deployment/
      Services/NetworkPolicies present.
- [ ] Live-cluster Scenarios 1-7 (Phase 8) all pass against a real `kind` cluster, including
      Scenarios 4-6 which prove approve/reject/replay-safety via the UI's token-free path with NO
      Slack/webhook configured, and Scenario 7 (new this session) which proves a missing/wrong
      `confirmationCode` is rejected (`403`) without touching the cluster and without locking out
      the legitimate, correctly-coded follow-up call.
- [ ] `POST /apply`'s response includes a `confirmationCode`, and `POST
      /apply/:approvalId/resolve` genuinely rejects (`403`) when it is missing, wrong, or already
      consumed — the direct proof of this session's user-requested safeguard.
- [ ] `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbital-remediation` shows
      exactly the 2 narrow verbs on the 2 narrow resource types.
- [ ] `VerdictDetail.tsx`'s read-only sentence is now conditional, not a blanket claim.
- [ ] `VerdictDetail.tsx` renders a working Approve button AND a working Reject button while an
      approval is pending — not just the original "Apply" request action (the direct fix for the
      blocking finding).
- [ ] No regression in the other 3 orbits' existing verdict schema/round-trip/recall tests.

---

## Recommended Skills for BUILD (SKILL_HINTS for Router)
- React/Vite UI work (Phase 7) → `react-best-practices` (if approved in this project's CLAUDE.md
  complementary-skills table; none currently listed for this project beyond
  `cc_chrome_devtools_mcp_skill`/`code-simplifier` — router's call).
- No MongoDB or other domain-specific skill applies to this feature.

## Confidence Score: 78/100
- Every file this plan touches was read fresh this session (not assumed) — recommendation/verdict
  schemas, the real investigation code, the real tool return shapes, the real audit-log bridge
  convention, the real orchestrator/server/UI/Helm structure, and the real `hitl` source,
  **re-verified this pass**: `broker.ts`'s exact token lifecycle (`request()` never returns it),
  a fresh project-wide grep confirming `server` has zero auth code today, **and this session: the
  real current `assembleAndAppendVerdict()` signature (5 params, correcting Phase 3's earlier
  miscount)**. (+24)
- Edge cases are documented for the highest-risk new logic (binding-ambiguity fail-closed,
  idempotent delete-on-404, audit-append endpoint hardening, broker-restart data loss, custody-token
  single-use/replay, resolution-channel bookkeeping, UI/Slack race resolution, **and this session:
  confirmation-code entropy/timing-safe comparison, the deliberate non-destructive-on-mismatch
  deviation from the custody-token pattern, UI-state-loss-on-reload, and the ordering interaction
  between the new confirmation-code gate and the pre-existing custody/broker gates (Phase 4's
  spec section explicitly re-derives the changed 403-vs-404 semantics rather than leaving it
  implicit)**). (+19)
- Test commands are specific and exist today in this exact form for every package touched,
  including 2 live-cluster scenarios (4-6, originally added) that directly re-prove the blocking
  finding is fixed with no Slack/webhook configured, **and this session: a new Scenario 7 that
  directly re-proves this session's safeguard rejects a missing/wrong code while proving no
  lockout occurs, plus new unit-level assertions in `custody-store.spec.ts` and
  `http-server.spec.ts` for the same non-destructive-on-mismatch property**, not just at the
  unit-test level. (+19)
- Risk mitigations are concrete and tied to specific spec assertions, not aspirational, including
  the risk rows on `server`-level auth (revised this session to reflect the narrowed, not
  eliminated, gap) and custody-store in-memory-only, **plus 3 new risk rows this session**
  (`ConfirmationCodeStore` in-memory-only; UI-state-loss-on-reload; non-destructive-on-mismatch
  guessing surface), all reasoned through explicitly rather than hand-waved. (+16)
- Held back from higher: this is the first feature in the project spanning 5 packages + Helm +
  live-cluster proof in one plan, with a genuinely new infrastructure topology (second Pod, new
  internal HTTP surfaces) that has no direct precedent to copy verbatim in this repo — some
  BUILD-time surprises in the exact `node:http` server wiring or NetworkPolicy syntax are
  plausible even though the design itself is sound. The token-custody mechanism is
  new-to-this-codebase (no prior local precedent to copy, unlike most of this plan's other
  choices), so some BUILD-time refinement of its exact wiring (e.g. where the shared
  `CustodyCapturingNotificationSink`/`ResolutionChannelTracker`/`ConfirmationCodeStore` instances
  get constructed and threaded through `main.ts` vs. `http-server.ts`) is plausible, though the
  underlying security reasoning is not in question. **This session's confirmation-code addition is
  itself new-to-this-codebase with no local precedent (unlike the token-custody mechanism it sits
  alongside, this is the plan's second wholly novel security primitive), and it introduces one more
  moving part into an already-nontrivial `http-server.ts` request-handling order — the score is held
  slightly below the prior pass's 80 to reflect this added surface, even though every new piece is
  concretely specified, reasoned through with explicit alternatives, and covered by both unit and
  live-cluster proof.**

**Key Assumptions**:
- `remediation-executor` and the new orchestrator audit-append listener are both plain `node:http`
  (no new HTTP framework dependency) — if BUILD finds this awkward relative to NestJS conventions
  elsewhere, that's a cheap, local, non-architectural change.
- A 15-minute default approval timeout and ports 8090/9091 are reasonable, overridable defaults,
  not load-bearing choices.
- `server` having no application-level auth today is treated as an already-accepted,
  out-of-scope-for-this-fix condition for every endpoint OTHER than the resolve action — this plan
  still does not "fix" it globally by inventing a new auth layer, per the user's own explicit,
  scope-bounded choice.
- **(New this session.)** The `confirmationCode`'s entropy (32 random bytes, matching
  `callbackToken`) is treated as sufficient to make guessing infeasible within the 15-minute
  approval window without any attempt-limiting/lockout mechanism — this is the load-bearing
  assumption behind `consumeIfValid()`'s non-destructive-on-mismatch behavior; if BUILD or a future
  reviewer disagrees, adding a bounded attempt counter (also cleared on approval-window expiry) is
  a small, local, non-architectural change to `ConfirmationCodeStore` alone.

## Findings
- The design doc's own "Flagged For Planner" items are all resolved above with concrete evidence:
  RBAC/Deployment shape (separate Pod, hard K8s-mechanics reason), `hitl` location (`packages/core`
  subdirectory, 3-for-3 precedent), evidence-log event shape (`AuditAppender` + `remediation.*`
  tool-prefix convention, mirroring `verdict-log.ts`), UI treatment (confirmation modal + SSE-driven
  live status, first draft flagged `[CHECKPOINT]` for restyling only).
- A genuine, previously-undocumented gap was found and closed: today's `service-account-cluster-admin`
  investigation has NO structured field naming the offending binding anywhere in its output — this
  plan adds the deterministic resolver that closes it (Phase 3), which is new functionality, not a
  wiring task.
- **(New this pass.)** The blocking finding's own suggested wording ("session/UI-authenticated
  confirm endpoint") does not literally apply to this codebase — `server` has no session/auth
  concept at all today (confirmed by a fresh, project-wide grep of `packages/server/src`). This
  plan does not invent one; it resolves the finding using `server`'s EXISTING trust boundary
  (network reachability), which is no weaker than what the original `/apply` endpoint already
  relied on. This is flagged here, not silently assumed, because it means "a UI click approves" and
  "a UI click merely requests" have historically carried the same real-world authorization weight
  in this codebase — worth the user's awareness even though it does not block this plan (adding
  `server`-level auth, if desired, is a separate, larger, cross-cutting feature outside this
  finding's scope).
- **(New this pass.)** Phase 4, which the task instructions listed among phases not to be touched
  without justification, required substantial revision (new `custody-store.ts`, a new internal
  route, new `main.ts` wiring) because the token-custody mechanism can only be implemented in the
  same process that owns the `InMemoryApprovalBroker` instance — there was no way to fix the
  blocking finding without this. Phase 8 similarly required 3 new live-cluster scenarios to prove
  the fixed capability actually works end-to-end, not just at the unit-test level. Both are called
  out explicitly per the task instructions' own requirement to flag forced follow-on changes.
- **(New this session.)** A second, independent fresh-review pass verified the above token-custody
  revision is mechanically sound (0 blocking findings) but surfaced one substantive advisory
  finding: the custody fix genuinely widens who can single-handedly resolve a pending approval
  (previously gated by possessing `callbackToken`; now gated by nothing beyond network
  reachability to `server`). The user was asked to ship as-is or add a safeguard, and explicitly
  chose to add one — against the router's own recommendation, which is honored here without
  re-litigating it. This session's `confirmationCode` mechanism (Durable Decision 9) closes that
  specific gap. Per the task's own instructions, Phase 4/6/7/8 required real changes to implement
  this (new `ConfirmationCodeStore`, a widened `/apply` response, a widened `/apply/respond`
  request, new UI component state, 1 new live-cluster scenario) — Phase 5 (Helm) was explicitly
  checked and confirmed NOT forced to change (same route/port/container, only a body-shape change).
- **(New this session.)** Two minor items from the same review pass are also fixed in this
  revision: Phase 3's "5th argument" wording corrected to "6th argument" (the real
  `assembleAndAppendVerdict()` signature has 5 existing params, re-verified fresh this session
  against `packages/orbit-workloads/src/investigations/assemble-verdict.ts`); and the naming
  collision between `GET /api/approvals/:id/confirm` (Slack path, `server`) and
  `POST /apply/:approvalId/confirm` (UI path, `remediation-executor`) resolved by renaming the
  latter to `POST /apply/:approvalId/resolve` (Durable Decision 10) — chosen over renaming the
  human-facing Slack-path route because the `remediation-executor` route is a machine-only
  internal RPC with no product-facing copy or bookmarked URL to preserve.

## Task Status
- Follow-up tasks created: None (router creates BUILD-phase tasks after this plan is approved).
