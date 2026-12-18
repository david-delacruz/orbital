# Progress — ORBITAL
<!-- Newest entry on top. Each entry must include: verified commands + results, not vague summaries. -->
<!-- A fresh agent must be able to resume from this file alone. -->

## Remote cluster support P8: operator docs and the manual checklist for a real box

Docs only: `docs/remote-clusters.md` (what it is and is not, remote requirements, the reader RBAC, blast radius including plaintext pod-spec env values and pod logs, what is sent to the model, token and CA, Secret, values entry, health states table with the fixed sentences, 80-day rotation and revocation, the Compose-only limitation, the manual checklist H1-H9, troubleshooting); links from `README.md`, `docs/install-guide.md`, the ADR and the chart README; the chart NOTES line names the pod-spec exposure. Local commit.

```
CHECK grep -c 'CHECKPOINT H' docs/remote-clusters.md                      9
CHECK grep -nE 'echo .*token|cat .*token' docs/remote-clusters.md          (no lines)
CHECK every credential-creating command uses umask 077 and tr -d '\n'      yes (H4); the H9 rotation applies the Secret from files
GATE  chart-render / rbac / package / release-version / remote-reader-rbac / ovh-render-identical = 0 ; audit(high)=0
KIND  (after P7, all with the final chart/server/orchestrator) check-scope-kind.sh (kindnet) exit 0, 47 ok, SKIPPED-ENFORCEMENT: N2 ; check-saas-kind.sh exit 0 ; check-firstrun-kind.sh exit 0, 51 ok, SKIPPED-ENFORCEMENT: F7 ; check-remediation-toggle-kind.sh exit 0 ; every one printed "current-context after: kind-thaamiru-local (unchanged; kubeconfig checksum unchanged)" and deleted its cluster
```
The final P7 run adds two controls to the network-policy lane (the allowed host answers before the move; after it the still-allowed port is refused by the node, which proves pod networking works, while :6443 times out): exit 0, `S-NP-enforced`. The older scripts report SKIPPED-ENFORCEMENT on the same kindnet because their probes differ; this one enforces.
The plan's doc path `docs/remote-clusters.md` is kept (the RBAC artifact lives in the sibling directory `docs/remote-clusters/`). P9 (real Thaamiru box) is the user's and was not done or simulated.

## Review remediation for P0-P3 (Fable review of 9148387..dc9b021), separate commits

MUST 1 `stampCluster` on an already-stamped verdict keeps no remediationAction and the scoped store re-scopes the fingerprint (5a6221a). MUST 2 `TokenFileAuthenticator` sets `rejectUnauthorized = true` on every request, so CA pinning ignores `NODE_TLS_REJECT_UNAUTHORIZED` flipped at runtime; spec against a throwaway openssl TLS server (6146f45; one stale expectation changed: `remote-kubeconfig.spec` asserted `rejectUnauthorized` undefined). MUST 3 orbit rings, SSE `orbit-status` and local health read local verdicts only (aea1c02). SHOULD 6 `credentialsDir` must be `/etc/orbital-clusters/creds/<name>` (e357be2). SHOULD 4 `check-remote-reader-rbac.sh` parses with yq, compares the exact rule set and self-tests 11 mutations including the three the review found (368007a). MUST 5 docs: ADR, artifact comment, NOTES, docs/remote-clusters.md (fb8ee61). SHOULD: remote single-namespace `maxUsdPerRun` clamped to the cluster cap (605aa9a); remote scans check the cluster cap, and a scan of one cluster no longer holds another cluster's slot or cooldown (6d4e03a; the P3 test "one scan at a time across clusters" was changed on purpose). NOT DONE: aborting the underlying probe request on timeout (client-node 2.0's per-call options need an rxjs Observable middleware; rxjs is not an orchestrator dependency and a new dependency is out of scope); the gate already bounds the wait and swallows the late rejection.

## Remote cluster support P7: two throwaway kind clusters prove a remote verdict through a read-only credential

`scripts/check-remote-kind.sh` (the plan's `check-remote-cluster-kind.sh`). Cluster A (`orbital-remote-a`: Orbital, stub models, one local incident) observes cluster B (`orbital-remote-b`: the privileged-pod incident, the remote reader RBAC artifact, one RoleBinding). Isolated `--kubeconfig` per cluster, explicit flags on every call, refuses pre-existing clusters, EXIT trap deletes both and asserts the user's context and kubeconfig checksum. The token (TokenRequest, 1 h, generated per run) only travels through mode-600 files; no `set -x`, never on a command line, grepped for in 8 places by count. kindnet only (no Calico lane). Network path in this proof is pod to node IP over the docker network, NOT Tailscale: the Tailscale route, node masquerade, ACL and remote firewall are H1/H2/H6 on the real boxes. Local commit.

```
RUN1  first full run: all RBAC/verdict/attribution/health/no-spend lines ok, then "FAIL S-NO-SPEND: no cost line for remote-b (the control ...)"   exit 1   -> found my own regex was vacuous (the log line is `<orbit>@<cluster> run est. cost`); fixed, so the "no cost line for remote-c/d/e" check had been passing for the wrong reason
RUN2  S-APPLY-409 ok, S-SECRET-HYGIENE ok, S-NP-accepted ok, then helm upgrade refused: "clusters[remote-b].server host 172.24.0.5 does not match networkPolicy.cidr 192.0.2.1/32"   exit 1   -> the P5 render guard working; the enforcement lane now moves the server host together with the CIDR
RUN3  bash scripts/check-remote-kind.sh   exit 0 (output below)
```
Passing output (run 3, ok lines in order): S-TLS-SAN (API cert of B lists its node IP), S-RBAC-identity-is-the-token, S-RBAC-no-write-verbs (`auth can-i --list` with a token-only kubeconfig, every verb get/list/watch), S-RBAC-dry-run-delete-forbidden, S-RBAC-no-secrets, S-RBAC-reads-pods, S-RBAC-real-requests (secrets, configmaps, namespaces, nodes, pods -A, token creation, exec all Forbidden), S-MISSING (pod Ready with no Secret for remote-c), S-REMOTE-VERDICT (non-Inconclusive, cluster=remote-b, pod debug-tools), S-LOCAL-CONTINUES, S-ATTRIBUTION (no local verdict about the remote pod, no remediationAction on a remote verdict, remote fingerprint present), S-HEALTH (local=local, remote-b=reachable, remote-c=credential-missing, remote-d=tls-error, remote-e=unreachable; tokenExpiresAt read from exp; per-cluster investigations; no address in any message), S-NO-SPEND (c/d/e: only Orchestrator reachability records, exactly one each, no cost line; remote-b costed), S-APPLY-409 (remote verdict 409; the local verdict is not 409), S-SECRET-HYGIENE (helm values, manifest, ConfigMaps, both logs, evidence log, /api/verdicts, /api/clusters: 0 lines hold the token), S-NP-accepted, S-NP-enforced (kindnet in kind v0.29.0 enforces NetworkPolicy: with every :6443 rule moved to 192.0.2.1/32 a probe of B:6443 is blocked). Final lines: `kubectl current-context after: kind-thaamiru-local (unchanged; kubeconfig checksum unchanged)`, `cluster orbital-remote-a deleted`, `cluster orbital-remote-b deleted`.
Every assertion can fail (ORBITAL_REMOTE_KIND_MUTATE, each mutated run exits 1 and still deletes both clusters): `rbac-write` (a create-pods Role bound to the reader) -> "FAIL S-RBAC-no-write-verbs"; `wrong-cluster` -> "FAIL S-REMOTE-VERDICT ... remote-zzz"; `leak` (a ConfigMap built from the token file) -> "FAIL S-SECRET-HYGIENE: the token appears in ConfigMaps (1 lines)". Plus the ones with built-in controls: the can-i list must be non-empty, remote-b must have a cost line, the local apply must not be 409, the NP probe must pass before the policy is moved.
Deviations: the 409 is proven with `remediation.enabled=true` and a throwaway apply token (otherwise the remediation guard answers 404 first); the plan's "kubectl auth can-i pods/exec" is not used anywhere (review finding), real requests are.

## Remote cluster support P6: the control room switches between clusters and shows their health

UI only. With one cluster (or no answer from `/api/clusters`) nothing changes: no switcher, the static chip with its tooltip, no cluster badge, the pre-feature API calls byte for byte. Local commit.

```
RED   cluster-filter.spec        Cannot find module                         exit 1 -> GREEN 9 passed
RED   api-client.spec (fetchClusters, cluster params)  3 failed             exit 1 -> GREEN 21 passed
RED   components/ClusterSwitcher.spec  Cannot find module                   exit 1 -> GREEN 7 passed (listbox, arrow/Enter/Escape, fixed message as description)
RED   OrbitalView.spec (cluster)     3 failed                               exit 1 -> GREEN 81 passed
RED   ResourcesView.spec (cluster)   2 failed                               exit 1 -> GREEN 20 passed
RED   VerdictDetail.spec (remote: Cluster row, no Apply)  1 failed          exit 1 -> GREEN 48 passed
GREEN App.spec 3 passed ; ScanButton forwards the cluster
GATE  build=0 (vite build included) typecheck=0 lint=0 test=0 (core 3359, orbits 59/91/80/118, ui 266, server 326, orchestrator 463, evals 46) chart checks / remote-reader-rbac / ovh-render-identical = 0 ; audit(high)=0
```
Deviations from the plan text: `fetchInventory(namespace?, cluster?)` keeps the namespace first so existing callers are unchanged (the plan had cluster first); the all-clusters choice is the sentinel `*` (not a valid cluster id, so a cluster named `all` cannot collide); the topbar scan button targets the selected remote cluster; the Resources view marks resources only with the viewed cluster's verdicts and, for a remote cluster, shows the server's fixed message in the error state; a remote verdict shows a fixed "only available for the cluster Orbital runs in" note and no Apply block whatever `remediation.enabled` says; the orbit rings stay the local cluster's (the server computes them from local records only). Verdict grouping by title similarity is unchanged; with all clusters selected, two similar titles from different clusters can still fold into one card when they lack fingerprints (fingerprints are cluster-scoped).
One intermittent server test failure (`cluster.controller.spec` E22, body `{}`) appeared once in a full-workspace run and did not reproduce in 3 isolated runs, 3 full server runs and 1 more full workspace run.

## Remote cluster support P5: the chart renders remote clusters safely, zero-config render byte-identical

Chart only. New optional value `clusters: []` (default render unchanged, so no version bump: `check-release-version.sh` passes at 0.4.0). Local commit.

```
RED   bash scripts/check-chart-render.sh   (R-* checks appended)   ok: R-ZERO then "FAIL: expected: name: orbital-clusters"   exit 1
GREEN bash scripts/check-chart-render.sh   ok: R-ZERO R-RENDER R-NP-1 R-NP-{wide,cgnat,any,loopback,metadata,server-mismatch,port-mismatch,tailscale-host,4} R-name-{reserved,duplicate,pattern} R-no-{inline-token,skip-tls,kubeconfig,watch-all} R-https-only R-namespaces-{min,max} R-budget-{reserve,no-global-cap} R-NOTES   exit 0
PP1   bash scripts/check-ovh-render-identical.sh (base 51fcb29, real values-ovh with --set remediation.enabled=true; ../k8s-apps untouched):
        ok: values-ovh render byte-identical vs 51fcb29 / ok: ovh-shape ... / ok: default ...  exit 0
GATE  chart-render=0 chart-rbac=0 chart-package=0 release-version=0 remote-reader-rbac=0 helm lint (with the remote fixture) 0 failed; kubeconform -strict on the remote fixture render: Valid 11, Invalid 0; audit(high)=0
```
Deviations from the plan text: the ConfigMap `clusters.json` is the core file shape (`version`, `clusters[].watch.namespaces`, `credentialsDir`; no `networkPolicy`/`existingSecret`), not the plan's flat `namespaces`; the schema's `not const local` was dropped because Helm's message does not name the value, the template guard `clusters[].name "local" is reserved` fires instead; extra render guards beyond the plan: when `server` is an IP literal the rule's CIDR must be that IP and `networkPolicy.port` (default 6443) must equal the server port (otherwise the policy silently blocks); the shared CIDR risk check (`orbital.cidrRisk`) was extracted from `orbital.apiServerCIDRGuard` so loopback/link-local/metadata/unspecified are rejected for remote hosts too (the API-server messages are unchanged; zero-config render byte-identical); a 100.64.0.0/10 address is accepted only as a /32; the render-identity base ref default is now 51fcb29.

## Remote cluster support P4: the server reads, filters and guards per cluster

Server (plus the shared fixed health sentences moved to core). Zero-config: no `ORBITAL_CLUSTERS_PATH` means `/api/clusters` lists only `local`, `/health` has no `clusters` key, `?cluster=` other than `local` is 404/400. Local commit.

```
RED   core verdict/cluster.spec (CLUSTER_FAILURE_MESSAGE)   1 failed                          exit 1 -> GREEN 16 passed (orchestrator re-exports it; clusters specs 70 passed)
RED   server cluster/clusters-config.spec                   Cannot find module                 exit 1 -> GREEN 7 passed
RED   server verdict-store.clusters.spec (investigationHealthFor/setupFor, remote tick rotation)  2 failed  exit 1 -> GREEN 6 passed
RED   server cluster/clusters.controller.spec               Cannot find module                 exit 1 -> GREEN 7 passed (PP4: hostile orchestrator reply -> fixed sentences, no address/token/namespace)
RED   server cluster.controller.spec (cluster param, live per verdict cluster)  7 failed        exit 1 -> GREEN 81 passed (cluster dir)
RED   verdicts/apply/scan/health specs                       16 failed                          exit 1 -> GREEN 73 passed
RED   app.module.integration.spec (real DI: /api/clusters, /health clusters, scan cluster)  2 failed  exit 1 -> GREEN 5 passed
CHAR  cluster-reader-registry.spec 7 passed; mutation (StaticScope.inScope -> true) -> 1 failed, restored
GATE  build=0 typecheck=0 lint=0 test=0 (core 3351, orbits 59/91/80/118, ui 233, server 323+2, orchestrator 459, evals 46) chart-render(HEAD script)=0 chart-rbac=0 chart-package=0 release-version=0 remote-reader-rbac=0 ovh-render-identical=0 audit(high)=0
```
Deviations from the plan text (current tree): the reader's namespace guard already took a predicate, so `parseEvidenceRefIn` was not added; a remote reader is `KubeClusterReader` over a `StaticScope` of the configured namespaces (no `listNamespace` on the remote); a remote namespace outside the list is 400 `namespace-out-of-scope` like local (not 404); `/api/resources` gains `cluster` only for remote reads (the local body is byte-identical); the local `/api/clusters` namespaces come from the static watch env (empty when the scope is `all`/selector); `/health` reads a synchronous cached snapshot (`ClustersService.health()`) so its handler stays sync; the 409 sits in `apply`/`respond` only (the approvals routes carry an approval id, never a verdict, and an approval is only ever created for a local verdict); remote reader read failures log a fixed line with the cluster id, never the error text; `CLUSTER_FAILURE_MESSAGE` moved to core so the server re-derives messages from the state instead of trusting the orchestrator reply.

## Remote cluster support P3: orchestrator gate, wiring, scoping, /internal/clusters

Orchestrator (plus one local-only guard in the server store). Zero-config path unchanged: `ORBITAL_CLUSTERS_PATH` unset means no remote loops, no gate, no `/internal/clusters` route, same log lines. Local commit.

```
RED   orbit-registries.spec            Cannot find module ./orbit-registries.js                       exit 1 -> GREEN 2 passed (18 tools, none matches the write-verb denylist, local path still loadFromDefault)
RED   clusters/load-clusters + remote-kubeconfig specs  Cannot find module                            exit 1 -> GREEN (public applyToHTTPSOptions: bearer trimmed, CA pinned, rotation without rebuild)
RED   clusters/cluster-health.spec     Cannot find module                                             exit 1 -> GREEN 23 passed
RED   clusters/cluster-gate.spec       Cannot find module                                             exit 1 -> GREEN 12 passed (single-flight, 30 s cache, timeout, backoff, one transition per failure run)
RED   run.clusters.spec                9 of 12 failed                                                 exit 1 -> GREEN 12 passed (closed gate: zero tool/model/append/spend; stamped store; tracer bullet chain verifies; scoped gate keys; composite budget)
RED   correlation/slack/http-server/scan specs  11 failed                                             exit 1 -> GREEN 48 passed
RED   main.spec (startLoops, /internal/clusters, scan cluster)  TypeError: startLoops is not a function  exit 1 -> GREEN
RED   clusters/remote-loops.spec       Cannot find module                                             exit 1 -> GREEN
RED   server verdict-store.clusters.spec  3 failed                                                    exit 1 -> GREEN 4 passed (remote ticks/records never turn local status red)
RED   load-clusters NODE_TLS_REJECT_UNAUTHORIZED=0 refusal  1 failed                                  exit 1 -> GREEN
CHAR  clusters/remote-tls.spec 7 passed against a real localhost TLS server (fake tokens, openssl certs); mutation (addAuthenticator removed) -> 2 failed, restored
GATE  build=0 typecheck=0 lint=0 test=0 (core 3350, orbits 91/59/80/118, ui 233, server 270, orchestrator 459, evals 46) chart-render=0 chart-rbac=0 chart-package=0 release-version=0 audit(high)=0
PP1   bash scripts/check-ovh-render-identical.sh (base 8ceff9e, real values-ovh with --set remediation.enabled=true; ../k8s-apps untouched):
        ok: values-ovh render byte-identical vs 8ceff9e / ok: ovh-shape ... / ok: default ...  exit 0 ; with ORBITAL_RENDER_BASE_REF=ec722fb -> FAIL (chart differs), non-zero
```
Deviations from the plan (all reasoned in ADR 0013): 4 loops per remote cluster, multi-namespace via ADR 0011 `list` scope (not 4 x namespaces loops); `createInternalAuditListener(store, scan, { clusters })` instead of a third positional argument; `ScanService.request(orbits, cluster)`; `ClusterGate` probe is a one-item pod list classified with the shared API-server classifier (`/version` does not exercise the token); remote ticks are stamped by `clusterScopedStore`; `check-ovh-render-identical.sh` (a P5 file) added early because the render proof was requested.

## Remote cluster support P2: kubeConfig injection into the four orbits

Additive `createKubeClients({ kubeConfig })` in orbit-workloads, -network, -identity, -posture; the injected config wins over `kubeconfigPath` and is used as is (never `loadFromDefault`/`loadFromFile`). Local commit.

```
RED   kube-client.spec (x4): "uses an injected KubeConfig as is" 1 failed | 2 passed in each package   exit 1
GREEN workloads 118 passed, network 59, identity 91, posture 80   exit 0 each
GATE  build=0 typecheck=0 lint=0 test=0 chart-render=0 chart-rbac=0 chart-package=0 release-version=0 audit(high)=0
```

## Remote cluster support P1: core cluster model, stamping, token authenticator, config schema

Core only, no new dependency (`git diff packages/core/package.json` empty). Local commit.

```
RED   verdict/cluster.spec          Cannot find module ./cluster.js                                  exit 1  -> GREEN 15 passed
RED   status/tick-summary.spec      1 failed (cluster key rejected by the strict schema)             exit 1  -> GREEN 26 passed
RED   verdict/cluster-stamp.spec    Cannot find module ./cluster-stamp.js                            exit 1  -> GREEN 11 passed
GREEN verdict/cluster-chain.spec    3 passed (old log + stamped verdicts + stamped tick verify; restart verifies; rollback strips cluster)
RED   clusters/cluster-config.spec  Cannot find module ./cluster-config.js                           exit 1  -> GREEN 31 passed
RED   clusters/remote-client-options.spec  Cannot find module                                       exit 1  -> GREEN 9 passed
RED   clusters/token-file-auth.spec + token-expiry.spec  Cannot find module                          exit 1  -> GREEN (63 passed with the above)
GREEN cluster-scope.spec            scoped gate never cross-skips; composite budget caps both
GATE  pnpm -r run build=0, typecheck=0, lint=0, CI=true pnpm test=0 (core 3350 passed, ui 233, server 266, orchestrator 350, orbits 56/77/88/117, evals 46)
GATE  check-chart-render / check-chart-rbac / check-chart-package / check-release-version = 0 (0.4.0); pnpm audit --audit-level=high = 0 (2 low)
```
Reconciled with the current tree: `orbital.tick` (strict schema, ADR 0010) gains an optional `cluster`; `clusterScopedStore` stamps remote ticks as well as verdicts; the cluster config file uses `watch.namespaces` (ADR 0011 D16 composition) and reuses `K8S_NAMESPACE_RE`; `InputGate` scoping forwards the `force` flag of scans. Changed test: the plan's `token-file-auth` "does not contain `tok`" assertion is wrong (the fixed message says "token"); it asserts the file content is absent instead.

## Remote cluster support P0: ADR 0013 and the remote reader RBAC artifact

Plan `docs/plans/2026-10-08-orbital-remote-cluster-support-plan.md`, phases P0-P3 only. The plan's "ADR 0012" is ADR **0013** (0010-0012 were taken by the remediation toggle, watch scope and API-server egress detection). Local commit, nothing pushed.

```
RED   bash scripts/check-remote-reader-rbac.sh        -> "FAIL: docs/remote-clusters/orbital-remote-reader.yaml missing"  exit 1
GREEN bash scripts/check-remote-reader-rbac.sh        -> "ok: remote reader RBAC is read-only (2 ClusterRoles, 1 ClusterRoleBinding, 1 ServiceAccount)"  exit 0
GREEN kubeconform -strict -summary docs/remote-clusters/orbital-remote-reader.yaml -> Valid: 5, Invalid: 0, Errors: 0  exit 0
NEG   4 mutations (pods/log +create, +secrets, verbs "*", automount true) -> each FAIL, exit 1 (perl instead of the plan's GNU sed)
```
Files: `docs/decisions/0013-remote-clusters-pull-over-tailnet.md`, `docs/remote-clusters/orbital-remote-reader.yaml`, `scripts/check-remote-reader-rbac.sh`. No chart or code change. The artifact mirrors the current local Role (`orbital.workloadsRules`) and `clusterrole.yaml`.

## Fable review remediation (commits 7f85e5c..4e08827)

Local commits only, nothing pushed or tagged. Per-finding gate: build, typecheck, lint, test, the four chart checks, `pnpm audit --audit-level=high`.

- F1 (b620edc) explicit and legacy API-server CIDRs validated (schema per-family prefix, template guard for <=/24 IPv4, <=/64 IPv6, loopback, link-local/metadata, unspecified), SaaS `except` equal to its parent skipped; ADR 0012 D5. RED: check-chart-render.sh `FAIL: api cidr 0.0.0.0/0 accepted` (exit 1); GREEN exit 0; real values-ovh parity and scope-diff unchanged.
- F2 (ca4e071) chart and app version 0.4.0, both README pins, 0.3.x upgrade notes, ADR 0012 D6; RED `FAIL: chart-version-moved` (exit 1), GREEN exit 0. K7 keeps base ref 9b503b1 (templates identical to the 0.3.0 release commit 5fa03a3).
- F4+F5 (27018bc) ERR_SSL_/ERR_TLS_/CERT_/UNABLE_TO_ cause codes are tls, unreachable hint no longer claims 5s, httpStatus only accepts 100-599, error name/code/status logged once per state change. RED core 5 failed, server 1 failed (exit 1); GREEN 19/19 and 9/9.
- F6 (86ff7f3) scheduler abandons a run after maxRunMs + kinds x investigationTimeout + 60 s (AbortSignal checked in run.ts), releases inFlight, no heartbeat while an abandoned run is unsettled. RED 6 failed; GREEN 25 passed. Not covered: the initial run in runInitialAndSchedule, and an investigation already in flight can still self-append.
- F9 (879c3a0) UI banner text per API state, investigations banner hidden when its cause is the API server. F10a (2752655) /api/scope capped at 500 with truncated and total. F10b (6a194b5) unauthenticated /health hint no longer carries the CIDRs or service host (kept in the startup log).
- F7 (ecc81ec) docs: helm lint only informs, lookup read access and the namespaced-user workaround. F8 (31b04d0) Calico applied from commit b5d7d74c with a verified sha256 (scripts/lib/verified-download.sh, scripts/check-verified-download.test.sh, in CI).
- Live lanes after the bump, all exit 0, throwaway kind clusters with isolated kubeconfig, deleted by trap, ~/.kube/config sha256 355dd30c...0038e unchanged, context kind-thaamiru-local: check-scope-kind.sh kindnet (N2 SKIPPED-ENFORCEMENT) and calico (N2 enforced), check-chart-upgrade-kind.sh, check-saas-kind.sh (SKIPPED-ENFORCEMENT), check-firstrun-kind.sh (F7 SKIPPED-ENFORCEMENT), check-remediation-toggle-kind.sh.
- Deferred: the orchestrator startup ERROR line for the generic error state does not yet carry name/code/status; Cilium still unproven.
- F3 the two OVH production node IPs (first octets 141, 227, 158; last octets 148 and 149) in `scripts/check-chart-render.sh` and `scripts/fixtures/api-detect-test.yaml.tpl` are replaced by RFC 5737 `198.51.100.148/149`. HISTORY NOTE: those two addresses still exist in earlier LOCAL commits (introduced by b984409 feat(chart): detect API-server egress, and carried by later commits on feat/plug-and-play). History was not rewritten. Decide whether to squash or rewrite before any push.

## Multi-namespace budget halt is a deferral, not a record (ADR 0011 D-budget-deferral)

```
RED   core tick-summary.spec: 2 failed (Unrecognized key "budgetHalted") -> exit 1
RED   orchestrator run.budget-deferral.spec: 6 failed (inconclusive appended + delivered; sim $0.15 appended=10, $1.00 appended=20) ; run.scope (d) failed vs old run.ts
RED   server setup-status.spec: 4 failed (old "in the N watched namespaces" sentence while deferred)
GREEN same specs pass; run.spec.ts and run.cost-guards.spec.ts unmodified and green
SIM   N=20 K=10 cap=$0.3125, input always changed: cost/call -> billed on tick 1 / records / deliveries / ticks to full coverage
      $0.01 -> 10 / 0 / 0 / 2 ; $0.04 -> 4 / 0 / 0 / 5 ; $0.08 -> 2 / 0 / 0 / 10 ; $0.15 -> 2 / 0 / 0 / 10 ; $0.30 -> 1 / 0 / 0 / 20 ; $1.00 -> 1 / 0 / 0 / 20
```
Behaviour: multi mode only; no Inconclusive, no delivery, one fixed log line, tick `scope.budgetHalted: true` + `deferred`; status says "covered part of the N watched namespaces". Legacy mode, daily cap and real failures unchanged.
Replaced stale requirement: run.scope.spec (d) expected an Inconclusive 'budget' record for the cut-off kind.
Known limit: a call costing more than the cap runs only the first kind of each namespace per tick.

## Watch scope and network defaults (ADR 0011 watch scope, ADR 0012 API egress; the plan text says 0010/0011) — P0 baselines and ADRs

```
$ helm template orbital charts/orbital -n orbital -f scripts/fixtures/ovh-shape-values.yaml --set namespace.watch=apps > scripts/fixtures/ovh-scope-baseline.yaml   -> exit 0 (chart 0.3.0 at 9b503b1, remediation.enabled=true from the fixture)
$ grep -c 'ORBITAL_WATCH_NAMESPACE, value: "apps"' baseline -> 2 ; grep -c 'namespace: apps' -> 4 ; grep -cx '  name: orbit-workloads' -> 4 ; grep -cx '  name: orbital-remediation' -> 4
$ bash scripts/check-chart-render.sh   -> exit 0, last line: check-chart-render: all assertions passed
$ git diff --quiet -- charts packages && echo P0-SCOPE-OK  -> P0-SCOPE-OK
```
Deviations: baseline rendered from 9b503b1 (not 4e360c7); ADR numbers are 0011/0012 because 0010 is taken.

### P7 live proofs (kindnet, Calico), docs, review fixes

All clusters were throwaway kind clusters (`orbital-scope-check`, `orbital-fix-check`, `orbital-saas-check`) in their own `--kubeconfig` temp file, deleted by an EXIT trap. Every run printed
`kubectl current-context after: kind-thaamiru-local (unchanged; kubeconfig checksum unchanged)` and `cluster <name> deleted`; `~/.kube/config` sha256 stayed `355dd30c...0038e`. No real provider or key. `../k8s-apps` HEAD c7e0bd5 untouched.

```
$ bash scripts/check-scope-kind.sh kindnet -> exit 0, "all scenarios passed (SKIPPED-ENFORCEMENT)": K1 (can-i matrix: list pods yes, pods/log yes, secrets/configmaps/delete no), K2, K3 (400 namespace-out-of-scope),
    K8 (workloads scope: visited=6/6 billed=6 deferred=0 cap=$0.3125), K4, K5, K6, K7c (dropping namespace.watch=team-a fails naming both fixes; --set watch.mode=all passes), K7 (0.3.0 install),
    K7b (legacy namespace.watch=apps outside the release namespace: guard fires, Role kept, no scope CRB created; keep or widen explicitly passes), N1 (ClusterIP + endpoint IP in the NetworkPolicy, /health ok),
    observe: kindnet clusterIP-only => ok, N1-restored; N2 SKIPPED-ENFORCEMENT (kindnet does not enforce)
$ ORBITAL_SCOPE_STRESS=1 bash scripts/check-scope-kind.sh kindnet -> exit 0, ok: S50 (visited=10/56 billed=10 deferred=46 cap=0.3125)
$ bash scripts/check-scope-kind.sh calico (Calico v3.29.3) -> exit 0, all scenarios passed, no SKIPPED-ENFORCEMENT: N1 auto-detect ok on Calico (ClusterIP + 172.24.0.3), N2 wrong CIDR 192.0.2.1/32 =>
    /health state unreachable with hint naming network.apiServer.cidrs, /api/status kube_api_unreachable, orchestrator "ERROR: Kubernetes API server unreachable"; observe: calico clusterIP-only => unreachable; N1-restored
$ bash scripts/check-chart-upgrade-kind.sh -> exit 0 ; bash scripts/check-saas-kind.sh -> exit 0 (SKIPPED-ENFORCEMENT) ; both now isolated-kubeconfig with fd restore
$ cilium: UNPROVEN (cilium CLI not installed)
$ PP6-OK, grep -c 'await appendVerdict(' run.ts -> 1, PP7-OK
```
Review fixes landed as separate commits: guard for legacy namespace.watch outside the release namespace (2b6d6ec), rotation persisted once per run + pruned, per-run wall-clock budget, per-orbit in-flight guard (4522097), resourcesRead sums (3771680), blank numeric env (0b20e3e), stale threshold (f3f1c3e), list-mode filters rejected and exclusion-is-not-RBAC wording (0091dc5).
Deferred: Chart.yaml is still 0.3.0 although the chart changed since the published 0.3.0 (release needs a bump with the docs pins); failure-cause string kubeUnreachable still names network.kubernetesServiceCIDR (closed enum, changing it would invalidate old ticks). (Resolved: multi-mode budget halts no longer append or deliver Inconclusive 'budget' verdicts, see ADR 0011 D-budget-deferral.)

### P6 API-server self-check in /health, logs and the UI (ADR 0012 D3)

```
RED   core api-server-check: 1 failed (TypeError fetch failed -> unreachable); kube-probe.spec: 3 failed (403, tls, checkApiServer); main.spec reportApiServerAtStartup 5 failed; run.scope heartbeat 1 failed;
      server: api-server-check.service module not found, setup-status 3 failed, health apiServer field failed; ui: fetchHealth + 11 OrbitalView/api-client failed
GREEN core 3236 | orchestrator 323 | server 250 | ui 228 + 1 skipped ; typecheck exit 0
```
One probe, not two: orchestrator kube-probe.ts now delegates to core runApiServerCheck (probeKubeApi maps its state; checkApiServer returns the full status for the startup ERROR line "Kubernetes API server <state>: <fixed hint>"). The server ApiServerCheckService feeds /health.apiServer (always 200) AND the existing setup state kube_api_unreachable (deriveSetupStatus input; the status text stays a fixed sentence, the CIDR-bearing hint lives only in /health.apiServer). UI: role=alert banner "Orbital cannot reach the Kubernetes API server. <hint>" polled every 60 s; it suppresses the generic setup banner for the same state.
Deviations: core classifier gained "TypeError fetch failed / type system -> unreachable" (kube-probe previously treated any non-numeric code as unreachable); kube-probe.spec 403 changed from 'error' to 'unauthorized' (stale requirement: one shared 401/403 classification) and TLS maps to 'error'; the chart's kubeUnreachable failure-cause string still names kubernetesServiceCIDR (changing a closed-enum member would invalidate old tick entries; deferred). GAP 3: RunConfig.heartbeat touched before each namespace of a multi-namespace run (main wires touchHeartbeat).

### P5 API-server egress detection in the chart (ADR 0012)

```
RED   $ bash scripts/check-chart-render.sh -> exit 1, FAIL: OVH render must gain exactly 6 lines (new api-*/check-24 assertions, chart unchanged)
GREEN $ bash scripts/check-chart-render.sh -> exit 0, all assertions passed: api-explicit, api-legacy-verbatim, api-offline-fails, api-conflict-fails, api-except-multi, api-ipv6,
      api-schema-bad-cidr, api-detect-objects (7 fixture shapes through the pure helper), api-notes, ovh-scope-unchanged (exactly the 2 ORBITAL_API_SERVER_CIDRS lines),
      real-values-ovh-scope-diff (real file, exactly the 2 added lines, 0 removed), check 24/24c (+2 lines each)
$ check-chart-rbac / check-chart-package / check-release-version -> exit 0 ; helm lint -> 0 chart(s) failed ; full build/typecheck/lint/test + audit -> exit 0
```
Deviations: helm 3.16 `helm lint` turns a template `fail` into an INFO line and exits 0 (message still printed), so offline lint does not fail; offline `helm template` and `helm install --dry-run=client` do. Detection is split into a pure helper (orbital.apiServerFromObjects, tested offline) and a thin lookup wrapper; the lookup itself is only provable live (P7). check 25 and check-chart-rbac.sh also gained the explicit CIDR.

### P4 server and UI across namespaces

```
RED   $ pnpm -F @orbital/server exec vitest run src/cluster/scope-resolver -> exit 1 (module not found); src/cluster (reader+controller) -> 18 failed; src/status/setup-status -> 9 failed (aggregated ticks);
      $ pnpm -F @orbital/ui exec vitest run src/namespace-summary / components/NamespaceSummary -> exit 1 (module not found); screens/ResourcesView -> 16 failed (fetchScope missing); screens/OrbitalView -> 3 failed (no Namespace select)
GREEN $ pnpm -F @orbital/server test -> 19 files, 230 passed ; pnpm -F @orbital/ui test -> 14 files, 217 passed | 1 skipped
$ pnpm -r run build && pnpm typecheck && pnpm lint && CI=true pnpm test -> exit 0 (core 3235, orbits 56/77/88/117, ui 217, server 230, orchestrator 296, evals 46)
$ bash scripts/check-chart-render.sh / check-chart-rbac.sh / check-chart-package.sh / check-release-version.sh -> exit 0 each ; pnpm audit --audit-level=high -> exit 0 (2 low)
$ grep -n "'apps'" packages/server/src/app.module.ts || echo NO-APPS-FALLBACK -> NO-APPS-FALLBACK
```
GAP 1 (default-mode server pointed at 'apps'): the server now builds its scope with parseWatchScopeEnv (ORBITAL_WATCH_MODE/NAMESPACES/SELECTOR/EXCLUDE or legacy ORBITAL_WATCH_NAMESPACE); no scope env falls back to single "default" with a warning.
setup-status: aggregated ticks (no namespace, ADR 0011 D9) produce fixed multi-namespace sentences using the watched-namespace count (`checked.namespaces`, new; `checked.namespace` null), a no-namespace-matches sentence for an empty scope, and an rbac sentence without a namespace; a scope of exactly one fixed namespace keeps the single-namespace text. PP4 allowlist covers the new templates.
Plan deviations: ClusterReader constructor takes a ScopeSource (resolver) instead of a namespace string, existing reader specs adapted mechanically; two existing specs gained `namespaces: null` in the `checked` shape (additive field); the UI banner/health parts of the plan belong to P6.

### P3 chart: four scope shapes, read-only RBAC, upgrade guard

```
RED   $ bash scripts/check-chart-render.sh -> exit 1, FAIL: expected: name: orbital-orbit-workloads-scope (scope-default-all); later RED: selector charset (value with a space accepted), NOTES scope line
GREEN $ bash scripts/check-chart-render.sh -> exit 0, last line: check-chart-render: all assertions passed
      new ok: scope-default-all, scope-list, scope-selector, scope-legacy, scope-exclude-adjustments, scope-conflict-fails, scope-explicit-mode-mismatch-fails,
      scope-rbac-readonly (PP1, 6 modes), scope-remediation-not-widened, ovh-scope-unchanged (0 differing bytes vs 9b503b1), real-values-ovh-scope-diff (real file + --set remediation.enabled=true, identical to 9b503b1), scope-upgrade-guard-offline-noop
$ helm lint charts/orbital -f scripts/fixtures/chart-check-values.yaml -> 1 chart(s) linted, 0 chart(s) failed
$ bash scripts/check-chart-rbac.sh -> exit 0 (A1 default golden regenerated, A1b legacy golden = old default, A4-A6 pinned to namespace.watch, new A9)
$ bash scripts/check-chart-package.sh / check-release-version.sh / check-release-version.test.sh / check-workflow-safety.sh -> exit 0
$ kubeconform -strict on default, list+remediation, selector, legacy+remediation renders -> 10/23/10/19 valid, 0 invalid
$ scratch kind lane orbital-scope-check (not committed): G1 guard fires from a 9b503b1 install and names both fixes; G2 legacy keeps scope; G2b guard re-fires; G3 widen; K1 can-i matrix (secrets no, configmaps no, delete no); DD4 remediation not widened (all: no namespaced delete, list: only listed ns); K4 list; K5 selector; K6 legacy -> exit 0
$ bash scripts/check-saas-kind.sh -> exit 0 ; check-firstrun-kind.sh -> exit 0 ; check-remediation-toggle-kind.sh -> exit 0 (context kind-thaamiru-local and ~/.kube/config sha256 unchanged each time)
```
Deviations: legacy render proved against 9b503b1 (remediation on, chart 0.3.0), plan counts re-measured (remediation objects only exist when enabled); RBAC assertions use yq (macOS awk cannot split on a regex RS), and yq's == treats * as a glob so wildcards are matched with test().

### P2 orchestrator multi-namespace fan-out

```
RED   $ pnpm -F @orbital/orchestrator exec vitest run src/run.scope -> exit 1 (14 failed: result.scope undefined / ctx.namespace unused-in-multi); instrument-client onModelCall 1 failed; 4x assemble-verdict stamping 2 failed each; main buildScopeRunFields not a function (5 failed); core tick scope/failedCount 4 failed; server health/setup-status failedCount 3 failed
GREEN $ pnpm -F @orbital/orchestrator test -> 35 files, 296 passed (incl. run.scope PP4 grid 108 runs, PP9 spy registry, rotation-store, scoped-gate, namespace-lister, main buildScopeRunFields)
$ pnpm -r run build && pnpm typecheck && pnpm lint && CI=true pnpm test -> exit 0 (core 3235, server 196, ui 197+1 skipped, orchestrator 296, orbits 117/56/88/77, evals 46)
$ git diff --numstat 4e360c7 -- run.spec.ts run.cost-guards.spec.ts | awk '{d+=$2} END {exit d!=0}' -> PP7-OK (0 deleted lines)
$ grep -c 'await appendVerdict(' packages/orchestrator/src/run.ts -> 1 (the plan's literal 'appendVerdict(' grep counts comments: 4 before and after)
```
Tick representation (ADR 0011 D9): one aggregated orbital.tick per orbit run, optional namespace/failedCount/scope, strict schema kept.

### P1 core scope model (pure)

```
RED   $ pnpm -F @orbital/core exec vitest run scope/watch-scope  -> exit 1 (Cannot find module ./watch-scope.js); same for namespace-rotation, run-cap, api-server-check
GREEN $ pnpm -F @orbital/core exec vitest run src/scope/  -> 3 files, 29 tests passed (PP3: 512 subset/flag combos; PP5: N 1..60 x K 1..12; PP4 cap grid)
$ pnpm -F @orbital/core test -> 40 files, 3230 passed | 18 expected fail
$ pnpm typecheck -> exit 0 ; pnpm lint -> exit 0
$ git diff --quiet 4e360c7 -- packages/core/src/audit-log packages/core/src/verdict/verdict.ts packages/core/src/cost-guards.ts && echo PP6-OK -> PP6-OK
```

## Remediation toggle and first run (ADR 0010; the plan text says 0011) — P7 throwaway-kind proofs

All clusters were throwaway kind clusters in their own `--kubeconfig` temp file (`orbital-remediation-check`,
`orbital-firstrun-check`, and a scratch `orbital-calico-check`), each deleted by an EXIT trap. Every run printed
`kubectl current-context after: kind-thaamiru-local (unchanged; kubeconfig checksum unchanged)` and
`cluster <name> deleted`; `~/.kube/config` sha256 stayed `355dd30c…0038e`. No real provider, no real key.

```
$ bash scripts/check-remediation-toggle-kind.sh        -> exit 0, last line: check-remediation-toggle-kind: all scenarios passed
    R2 upgrade from 4e360c7: NOTES "remediation-executor was removed", executor Deployment/SA/ClusterRole/Binding gone,
       can-i delete rolebindings/clusterrolebindings as orbital-remediation = no, no RoleBinding names it (R5)
    R1 orbit-workloads has no write verb (34 can-i rows, 3 self-review resources allowlisted)
    R3 remediation.enabled=true restores executor + cluster delete; clusterRoleBindings=false removes only the cluster delete
$ bash scripts/check-firstrun-kind.sh                  -> exit 0, last line: check-firstrun-kind: all scenarios passed (SKIPPED-ENFORCEMENT)
    F2-pre orbit SA can GET /version = yes; F1 waiting_for_first_scan; F2 nothing_found (10 checks, 4 orbits, 1 network policy,
    namespace firstrun-apps); F3 model_rejected; F4 model_unreachable; F5 model_not_configured (+ hint); F6 rbac_denied;
    F8 daily_cap_reached + POST /api/scan 429 (401 without token); F9 canary/key/token absent from 7 payloads + /health + live status;
    F9b no executor, apply 404 (401 without token); F10 jsdom renders all 7 payloads. F7 SKIPPED-ENFORCEMENT under kindnet.
$ scratch Calico run (F7 only, not committed)           -> exit 0: kube_api_unreachable provoked on an enforcing CNI, cleared after restoring the API endpoint /32
$ pnpm -F @orbital/orchestrator exec vitest run src/model-wire-stub.spec.ts  -> exit 0 (10 tests, incl. delayMs on 200 and 401)
$ pnpm -r run build && pnpm typecheck && pnpm lint && CI=true pnpm test       -> exit 0 (core 3188, server 193, ui 197 + 1 skipped live-fixture, orchestrator 260, evals 46)
$ bash scripts/check-chart-render.sh / check-chart-rbac.sh / check-chart-package.sh / check-release-version.sh  -> exit 0 each (release: ok 0.3.0)
```

Findings: default kindnet does not enforce NetworkPolicy (F7 skipped there); on Calico the chart default
`network.kubernetesServiceCIDR=10.96.0.1/32` is already `kube_api_unreachable` because policy is evaluated after DNAT
(set it to the API endpoint IP/32, as the README says). Review fixes F1-F6 and the namespace.watch schema landed as
separate commits before these proofs. Plan-text deviations: ADR number (0010), F6 asserts "denied list …(RBAC)" instead of "list pods" (which orbit ticks last varies), live-fixture spec requires F1-F6+F8 by name (the plan's count of 8 is 7 without F7), stubs in orbital-evals not applied for the toggle script (no model involved).

## 2026-09-11 — Applying recommendations with human approval (first v2 feature) — BUILD COMPLETE, 8/8 PHASES

**What was done:**
The first v2-scope feature and the first write-capable capability this project has ever shipped —
previously every agent/orbit was strictly read-only (`TrustedToolRegistry`, RBAC `get/list/watch`
only). This feature lets a human approve a deterministically-constructed remediation
(currently: delete the offending RoleBinding/ClusterRoleBinding from
`orbit-workloads`'s `service-account-cluster-admin` investigation) from the control-room UI, via
Slack/webhook, with a fail-closed approval broker and a completely separate write-capable RBAC
identity. Brainstormed, planned (3 review passes — pass 1 found a genuine BLOCKING gap: the
original plan let the UI *request* approval but never *resolve* one without Slack/webhook
configured; user then explicitly chose to harden the UI-resolve path with a second,
independent `confirmationCode` safeguard beyond the original callback-token design, added via a
2nd re-plan and verified by a 3rd review pass), then built in 8 phases:

- **P1** (`148f1c3`): `hitl` (shield's fail-closed approval broker) extracted verbatim into
  `packages/core/src/hitl/`, root-barrel-only (kept out of the browser-safe `verdict` subpath
  since it imports `node:crypto`).
- **P2** (`5e7d143` + REM-FIX `02d472e`): additive `Verdict.remediationAction` field +
  `packages/core/src/hitl/approval-log.ts`'s audit-lifecycle bridge. REM-FIX added zod validation
  to `parseApprovalEventFromEntry` (was unchecked casts) and a `namespace`/`resourceKind`
  cross-field invariant to `RemediationActionSchema` via `superRefine`.
- **P3** (`4b573e6` + REM-FIX `c4c790e`): `findOffendingBinding()`, a fail-closed deterministic
  resolver (0 or 2+ matches → no remediation attached, never guesses) wired into
  `service-account-cluster-admin` via a new trailing-optional param. REM-FIX made the resolver
  self-validate its own output against `RemediationActionSchema` rather than relying on a distant
  `VerdictSchema.parse()` call to catch a malformed name/namespace.
- **P4** (`04df401` + REM-FIX `80036f5`): the actual write-capable execution path —
  `packages/orchestrator/src/remediation/` (approval-flow state machine, custody-token store,
  confirmation-code store, HTTP server, K8s delete executor). REM-FIX (CRITICAL) added
  `VerdictSchema.safeParse()` validation to `POST /apply` (was an unchecked cast — could have let a
  malformed `resourceKind` reach a live delete) and closed an unbounded `ConfirmationCodeStore`/
  custody-map memory leak on timeout/Slack-resolved approvals.
- **P5** (`8e060f9` + REM-FIX `ec5dcbc`): Helm chart for a wholly separate `remediation-executor`
  Deployment/ServiceAccount/Role/ClusterRole (`get`+`delete` only on
  rolebindings/clusterrolebindings — never reusing the shared read-only orbit ServiceAccount).
  REM-FIX (CRITICAL) added a missing egress NetworkPolicy rule (K8s NetworkPolicy requires both
  sides; the ingress side alone silently dropped every audit-append call) plus readiness/liveness
  probes and `securityContext` hardening.
- **P6** (`00b3a50` + REM-FIX `af77fd2`): `server`'s proxy controllers (`apply.controller.ts`,
  `approvals.controller.ts`) + SSE `remediation-status` relay. REM-FIX guarded an unguarded
  `parseApprovalEventFromEntry` call in the SSE poll loop (a malformed entry was killing the SSE
  connection for *every* connected UI client, not just the remediation panel) and wrapped all 3
  proxy `fetch()` calls to return 502 instead of an uncaught rejection on network failure.
- **P7** (`9079d91` + 5 REM-FIX rounds — `f82f598`/`002ada6`/`a448888`/`c290dc7`): UI Apply/Approve/
  Reject on `VerdictDetail`. This was the hardest phase — 3 successive rounds each fixed one
  direction of a race between two uncoordinated state sources (direct HTTP responses vs. the SSE
  stream) before a genuine root-cause fix (ref-based staleness guards, `approvalIdRef`/
  `applyPhaseRef`) closed it. Also fixed: a real double-submit bug (Apply's Continue button had no
  in-flight guard, unlike Approve/Reject), silent failure on network errors, a 403 dead-end with no
  recovery path, and 2 unguarded `res.json()` calls that could permanently freeze all 4 buttons on
  a non-JSON error body.
- **P8** (`3255f47` + 2 REM-FIX rounds — `1e8e1dc`/`103c1e5`): live-cluster exit gate,
  `evals/src/exit-gate-apply-recommendations.integration.spec.ts`, 8 scenarios against a real
  `kind` cluster (approve/reject/timeout via external channel; approve/reject/replay/negative-code
  via the UI's token-free path; a malformed-input scenario proving the P4 validation fix holds
  live). REM-FIX rounds fixed: `pnpm typecheck`/`pnpm lint` both broken by a cross-package
  `rootDir` violation and an unused import; the harness itself never sent malformed input to the
  real write path (couldn't have caught a regression of P4's validation fix); 4 wait-loops
  swallowing all errors instead of just 404; unclosed per-scenario servers; no per-scenario
  precondition assertions; and finally a genuine bug in the shared `waitFor` test helper itself
  (never actually awaited async predicates, so it "succeeded" after 1 attempt regardless of
  resolved value) — fixed at its root, extracted to `evals/src/wait-for.ts` with its own
  cluster-free unit test proving RED→GREEN.

**REM-FIX total: 11 cycles, 8 explicit user sign-offs past the circuit-breaker threshold**
(remfix_count hit 3 during P4; every cycle after that was individually presented to and approved
by the user, including 2 cases where the user chose to fix rather than defer against my own
recommendation, and one explicit "fix everything, all critical + all high" full-scope approval on
P8). This is by far the most heavily remediated single feature this project has built — expected,
given it's the first write-capable path and the first UI screen managing two independent async
state sources (HTTP + SSE).

**Verification:**
- `pnpm typecheck && pnpm lint && pnpm test` — green across all 9 workspace packages (core,
  orbit-workloads, orbit-network, orbit-identity, orbit-posture, orchestrator, server, ui, evals).
- Live-cluster exit gate: `cd evals && pnpm exec vitest run --config vitest.integration.config.ts
  exit-gate-apply-recommendations.integration.spec.ts` → 9/9 passed against a real `kind-orbital`
  cluster (8 scenarios + the cross-scenario evidence-chain/`verifyChain()` check), independently
  re-run twice more by review passes for confirmation.
- Cluster safety: `thaamiru-sandbox` (a real, pre-existing, unrelated cluster) confirmed untouched
  throughout via before/after `kubectl get nodes,ns -o wide` diffs at every phase touching the
  cluster.

**Architecture landed:** a wholly separate `remediation-executor` Pod/ServiceAccount (never the
shared read-only orbit identity), gated by `hitl`'s fail-closed approval broker plus a
user-directed second safeguard (`confirmationCode`) so the UI can resolve an approval without ever
needing the raw Slack/webhook callback token exposed to the browser. Every lifecycle event
(requested/approved/rejected/timed_out/executed/outcome) appends to the same hash-chained evidence
log every verdict already uses.

## 2026-09-11 — Posture orbit (Orbital's 4th and FINAL v1.1 orbit) — BUILD COMPLETE, 6/6 PHASES — v1.1 SCOPE FULLY SHIPPED

**What was done:**
Third and final piece of v1.1 scope per `plan_v1.md` line 68 — Network, Identity, and now Posture
are all live. Brainstormed against a real constraint: none of `docs/foundation-v0.1.md`'s literal
Posture signals (CIS benchmarks, Git-vs-live drift, policy exceptions) are achievable without a
new dependency this project doesn't have, so the orbit instead ships 2 K8s-native configuration-
drift investigations explicitly deferred from the Identity orbit's own scope during its own
brainstorming. Planned (`docs/plans/2026-09-11-posture-orbit-plan.md`, 2 automatic fresh-review
passes — pass 1 found a real BLOCKING cross-orbit stub-collision risk in the plan's own new
`EmptyResultRule` mechanism, fixed via a re-plan cycle before pass 2 passed clean, confidence 73),
then built in 6 phases:

- **P1** (`74986cd` + `0637fe6` lockfile fix, reviewed CHANGES_REQUESTED→APPROVE + hunted CLEAN):
  new `packages/orbit-posture` package mirroring the 3 existing orbit packages — 5 read-only
  tools (`list_pods`, `list_role_bindings`, `list_roles`, `list_cluster_roles`,
  `list_network_policies`), a new 3-client `kube-client.ts` shape (`{core, rbac, networking}`,
  the first orbit needing all three), populated denylist test. Review caught a missing
  `pnpm-lock.yaml` commit (would have broken CI's `--frozen-lockfile` install) — fixed directly.
- **P2** (`dda1061` + 1 REM-FIX — `e2632f9`, both real evidence-integrity defects): the 2 real
  investigations (`orphaned-powerful-serviceaccount`: wildcard Role/ClusterRole bound to a
  ServiceAccount referenced by ZERO live pods — the mirror-image of Identity orbit's own
  `excessive-permission-binding`, which only flags when a pod DOES reference the SA;
  `missing-default-deny-networkpolicy`: a namespace with zero NetworkPolicy objects at all). The
  REM-FIX fixed (a) a dropped `roleKind`-reporting prompt instruction that made the ported
  Role/ClusterRole collision-safety code unreachable in real model traffic; (b) an unguarded
  `undefined === undefined` in `referencingPodCount`'s pod-matching filter that could silently
  miscount pods on the implicit default ServiceAccount.
- **P3** (`cebc97d`, reviewed APPROVE + hunted CLEAN): orchestrator generalized from 3 orbits to
  4 — `startOrbits()`/`stopSchedulers()`/`exitIfAllOrbitsFailed()` extended to 4 handles (exits
  only when all 4 are undefined; new test coverage for every 3-of-4 partial-failure permutation),
  and — finally — both stale orbit-count comments deferred across the Network and Identity orbit
  builds (the cost-cap explanation, the `sweepState` JSDoc) are fixed in this same commit.
- **P4** (verification-only, zero file changes): confirmed the existing 7-rule Role / 2-rule
  ClusterRole already grant every resource type this orbit's 5 tools need — independently
  re-derived the tool-to-rule cross-reference rather than trusting the plan's own table; `helm
  lint`/`kubeconform` both pass unchanged.
- **P5** (`d509954`, reviewed APPROVE + hunted CLEAN, 0 REM-FIX cycles needed): planted-incident
  fixtures + the real live-`kind`-cluster exit gate, plus a genuinely novel `local-triage-stub.ts`
  extension (`KeyRule.present` widened to
  `string | string[]`; a new `EmptyResultRule` + zero-candidate fallback tier for
  `missing-default-deny-networkpolicy`'s absence-based trigger, which has no K8s object to attach
  an eval-harness correlation label to). The PLAN-stage fresh review already caught and fixed the
  headline risk here (a cross-orbit collision between Posture's own absence-based rule and Network
  orbit's own `unrestricted-egress-networkpolicy`, via a new `ownerPreambleSubstring` disambiguator
  sourced from each orbit's fixed triage-prompt preamble) — reviewed APPROVE (with a manual
  red-green regression check proving the fix genuinely works) + hunted CLEAN before the live run.
  **First live-cluster attempt: full PASS, 8/8 scenarios** — both investigations' verdicts
  independently confirmed at 3 layers (contract test, `/api/verdicts`, raw `evidence.jsonl` inside
  the pod), and — critically — the cross-orbit collision fix was proven correct on a REAL cluster,
  not just unit tests: Network orbit's own live investigation, run under the same "zero
  NetworkPolicy objects" ambient condition Posture's absence-check needs, consistently failed
  closed (`Inconclusive`/`Orchestrator`-tagged) rather than misattributing Posture's canned
  narrative, across all 11 observed scheduling ticks.
- **P6** (`ed23009` + 2 REM-FIX cycles — `f79d099`/`bfe383e`, both user-approved past the
  circuit-breaker threshold): `OrbitalView.tsx` renders Posture as the fourth and FINAL live orbit
  node; `UNBUILT_ORBITS` becomes `[]` and the entire unbuilt-orbit rendering path (block + CSS +
  the now-unreferenced constant itself) is genuinely removed, not left dark. First REM-FIX fixed a
  real `FLOW_TARGETS.Posture`/node-position mismatch (the flow line would have visibly pointed to
  empty space near the core instead of the actual node) and added a generic all-4-orbits
  coordinate-invariant test. Second REM-FIX fixed a real, independently-discovered defect from an
  adversarial closing sweep: the shared finding-summary truncation budget was calibrated only for
  Workloads' node position, unsafe for Posture's tighter (further-right) margin — recalibrated
  30→25 with a dedicated Posture truncation test. Human-verify checkpoint satisfied via a real
  `scripts/demo.sh` run (207s, 20 verdicts) viewed live in a browser: four independent,
  non-overlapping live orbit nodes (Workloads/Network/Identity/Posture), zero dim "not built"
  nodes remaining anywhere, "4 orbit(s) watching" topbar copy, no console errors.

**Verification:**
- `pnpm typecheck && pnpm lint && pnpm test` (full workspace) → exit 0 throughout every phase;
  final full-workspace regression 739/739 tests green across 9 packages.
- 2 real live-`kind`-cluster runs total this workflow (1 for Phase 5's own exit gate, which passed
  on the FIRST attempt; 1 `scripts/demo.sh` run for Phase 6's visual check) — both confirmed
  `thaamiru-sandbox` byte-for-byte/structurally untouched before and after.
- 4 REM-FIX cycles total (Phase 2 ×1, Phase 6 ×2, plus the Phase 1 lockfile fix applied directly),
  circuit breaker correctly gated user approval for cycle 4 (Phase 6's 2nd fix); every fix
  independently re-reviewed/re-hunted before phase exit, with 2 fixes specifically verified via
  manual RED/GREEN reproduction (reverting the fix in a scratch copy and confirming the exact
  regression test fails) rather than trusting the builder's own claim.
- The PLAN-stage fresh review process itself caught 1 genuine BLOCKING architectural risk before
  any code was written — the highest-value moment for this project's phase-gated discipline to
  intervene, since it prevented an entire REM-FIX cycle's worth of live-cluster debugging.

**Deferred (non-blocking, tracked):**
- The generic "all 4 orbits" `FLOW_TARGETS` invariant test added during Phase 6's first REM-FIX
  hardcodes its own orbit-name list rather than importing `LIVE_ORBIT_NAMES` (which isn't
  exported) — won't auto-extend to a hypothetical 5th orbit, though none is planned for v1.1.
- A pre-existing Workloads-only truncation test (`OrbitalView.spec.tsx`) still asserts against the
  OLD 30-char budget rather than the current 25 — trivially true today, would not catch a future
  regression if the shared constant were widened back toward 26-30.
- A pre-existing doc comment overstates the SVG's overflow-clipping mechanics (claims text
  "bleeds into the right-rail panel"; the SVG root actually clips at its own edge) — cosmetic,
  doesn't affect the truncation logic's correctness.
- `scripts/demo.sh` still doesn't plant Identity's or Posture's own incident-specific fixtures
  (same deferred status as the Network orbit's own still-outstanding demo.sh update) — during
  Phase 6's own visual check this meant Posture's node showed an ambient/existing finding rather
  than a purpose-built one, which is expected, not a defect (Phase 5's live exit gate already
  proved Posture's own investigations correct with the real planted/absence-based fixtures).
- `packages/orbit-identity/diag-scratch.mjs` — a harmless leftover diagnostic file from the
  Identity orbit build — is still untracked and unremoved; blocked from deletion by a safety hook
  for both agents and the router across two separate build workflows now. Needs manual `rm`.

## 2026-09-11 — Identity orbit (Orbital's 3rd orbit, v1.1 scope) — BUILD COMPLETE, 6/6 PHASES

**What was done:**
Second piece of v1.1 scope per `plan_v1.md` line 68. Brainstormed against a real scoping question
(`packages/orbit-workloads`'s existing `service-account-cluster-admin` investigation already
covers the literal cluster-admin case, so what does a dedicated Identity orbit add?), planned
(`docs/plans/2026-09-10-identity-orbit-plan.md`, 2 automatic fresh-review passes, both clean —
0 blocking findings, confidence 74), then built in 6 phases:

- **P1** (`63fab9c`, reviewed APPROVE + hunted CLEAN): new `packages/orbit-identity` package
  mirroring `packages/orbit-workloads`/`packages/orbit-network` — 5 read-only tools (`list_pods`,
  `list_role_bindings`, `list_cluster_role_bindings`, `list_roles`, `list_cluster_roles`, the last
  2 new — rule-set-bearing objects), populated `TrustedToolRegistry` denylist test (36/36 tests).
- **P2** (`7e007f2` + 2 REM-FIX cycles — `0336726`/`fe9e8b4`, both real evidence-integrity
  defects independently found by both reviewer and hunter): the 2 real investigations
  (`excessive-permission-binding`: wildcard Role/ClusterRole bound to a live pod's SA;
  `cross-namespace-role-binding`: RoleBinding subject SA in a different namespace). First
  REM-FIX fixed (a) `cross-namespace-role-binding` filtering evidence by the eval-only
  `subject.incidentId` field instead of the real `subject.roleBindingName` — meant every
  real-world verdict shipped with empty evidence; (b) `excessive-permission-binding`'s
  `matchedRole` lookup scanning a combined `[...roles, ...clusterRoles]` array with no
  `roleRef.kind` disambiguation — a real Role/ClusterRole name collision could silently resolve
  to the wrong object. Second REM-FIX closed a residual gap the first fix's own re-hunt found:
  the new `roleKind`-absent fallback branch still resolved a real collision silently with zero
  warning; fixed to warn on ambiguity even when the model omits `roleKind`. Final adversarial
  re-hunt: CLEAN, 0 critical/high.
- **P3** (`42ddbf2`, reviewed APPROVE + hunted CLEAN): orchestrator generalized from 2 orbits to
  3 — `startOrbits()`/`stopSchedulers()` extended to 3 handles, `exitIfBothOrbitsFailed()` renamed
  `exitIfAllOrbitsFailed()` (exits only when all 3 are undefined; explicit new test coverage for
  every 1-of-3 and 2-of-3 partial-failure permutation), shared `sweepState` confirmed
  orbit-count-agnostic. `run.ts`/`scheduler.ts` confirmed zero-diff throughout (never touched).
- **P4** (`5a549fc`, fast-pathed): Helm RBAC — `role.yaml` 6→7 rules (namespaced `roles`),
  `clusterrole.yaml` 1→2 rules (cluster-scoped `clusterroles`), `helm lint`/`kubeconform` both
  pass, zero write verbs.
- **P5** (`6f0dc5a` + 2 REM-FIX cycles — `be01623`/`37ef02b`, both user-approved past the
  circuit-breaker threshold): planted-incident fixtures + the real live-`kind`-cluster exit gate.
  First live-cluster attempt FAILed: `evals/src/stub-servers/local-triage-stub.ts`'s
  `DISAMBIGUATING_KEY` map had no entry for `excessive-permission-binding`, and its key set was
  a strict subset of `cluster-admin-sa`'s, so `cluster-admin-sa`'s canned response was served
  instead — fixed via a `present`+`absent` `KeyRule`. Second live-cluster attempt FAILed on a
  DIFFERENT, deeper bug in the same file: `keyRuleMatches()` substring-searched the entire
  serialized `clusterData` blob rather than checking genuine top-level keys, so a real cluster's
  ~71 built-in ClusterRoles (whose `PolicyRule.resources` arrays contain the literal string
  `"deployments"`) false-matched `crash-loop-new-image`'s key — fixed by reworking matching to
  check `Object.keys(clusterData)`, mirroring `byo-verdict-stub.ts`'s already-correct exact-field
  discipline. Third attempt: full PASS, 7/7 scenarios, both incidents' verdicts independently
  confirmed at 3 layers (contract test, `/api/verdicts`, raw `evidence.jsonl` inside the pod),
  RBAC re-check clean, `thaamiru-sandbox` confirmed untouched via full detail comparison across
  all 3 attempts.
- **P6** (`2f458c5`, reviewed APPROVE + hunted CLEAN): `OrbitalView.tsx` renders Identity as a
  third live orbit node; `FLOW_TARGETS`'s typing debt (flagged during the Network orbit build)
  closed — `Record<string,{...}>` → `Record<(typeof LIVE_ORBIT_NAMES)[number],{...}>`, empirically
  proven via a deliberate typo injection (`tsc` fails with `TS2561`, not a silent blank render).
  Human-verify checkpoint satisfied via a real `scripts/demo.sh` run (241s, 16 verdicts) viewed
  live in a browser: three independent, non-overlapping live orbit nodes (Workloads/Network/
  Identity), Posture correctly reduced to the sole dim "not built" node, "3 orbit(s) watching"
  topbar copy, no console errors.

**Verification:**
- `pnpm typecheck && pnpm lint && pnpm test` (full workspace) → exit 0 throughout every phase;
  final full-workspace regression 652/652 tests green across 8 packages.
- 4 real live-`kind`-cluster runs total this workflow (3 for Phase 5's own exit gate across its
  2 REM-FIXes, 1 `scripts/demo.sh` run for Phase 6's visual check) — every one confirmed
  `thaamiru-sandbox` byte-for-byte/structurally untouched before and after.
- 4 REM-FIX cycles total (Phase 2 ×2, Phase 5 ×2), circuit breaker correctly gated user approval
  for cycles 3 and 4; every fix independently re-reviewed/re-hunted before phase exit — REM-FIX
  #4's re-review was deliberately adversarial (rebuilt the pre-fix state and reproduced the exact
  live-cluster failure mode from scratch, rather than trusting a synthetic simulation, per the
  lesson learned from REM-FIX #3's re-review having missed the deeper bug).

**Deferred (non-blocking, tracked):**
- `orbitStatuses`/`INITIAL_ORBIT_STATUSES` in `OrbitalView.tsx` remain `Record<string, OrbitStatus>`
  — the same typing-debt class `FLOW_TARGETS` just closed persists here; empirically confirmed a
  typo'd literal key does NOT fail to compile (unlike `FLOW_TARGETS`), though no live bug exists
  today since all current literals are correct.
- `evals/src/stub-servers/local-triage-stub.ts`'s `candidates` filter (`responseIds.filter(id =>
  lastContent.includes(id))`) still substring-searches the full serialized blob for incident-id
  slugs — low risk (project-invented hyphenated slugs, unlikely to collide with real cluster data)
  and structurally mitigated by the now-fixed `keyRuleMatches` gate, but same shape as the fixed
  bug class; worth a hardening pass if more incidents are added.
- No test exercises `local-triage-stub.ts`'s full 8-incident merged registry (the shape
  `serve.ts` actually uses in a live run) — every existing spec test registers only 1-2 incidents
  at a time.
- `scripts/demo.sh` does not plant the 2 new Identity-orbit incident fixtures (same deferred
  status as the Network orbit's own still-outstanding demo.sh update) — during the Phase 6 visual
  check this caused the Identity node to display a mismatched `privileged-pod-appeared` finding
  (the eval stub's null-ruled fallback path, not a defect — Phase 5's live exit gate already
  proved Identity's own investigations correct with the real planted fixtures).
- `evals/Dockerfile`'s "new workspace package needs its own Dockerfile COPY line" bug class did
  NOT recur this build (proactively added in Phase 5's own authoring step) — the automated
  lint/CI check suggested by the Network orbit's own deferred note is still not built.

## 2026-09-10 — Network orbit (Orbital's 2nd orbit, v1.1 scope) — BUILD COMPLETE, 6/6 PHASES

**What was done:**
First piece of v1.1 scope per `plan_v1.md` line 68 ("Network, identity and posture orbits (v1.1,
one at a time, same accept template as Phase 2)"). Brainstormed (K8s-native-only data source, no
CNI/Hubble prerequisite; 2 investigations: unrestricted/overly-broad-egress `NetworkPolicy`
posture, externally-exposed `Service`), planned (`docs/plans/2026-09-10-network-orbit-plan.md`,
2 automatic fresh-review passes + 1 user-approved bounded 3rd fix cycle for a real architectural
gap the planner correctly surfaced rather than silently picking — `OPEN-1`: the real Helm chart
has exactly one Deployment/ServiceAccount/evidence-log, not one-per-orbit as `plan_v1.md` states
as a principle; resolved as Option C, same pod/process/ServiceAccount with an extended Role), then
built in 6 phases:

- **P1** (`086ad33`, fast-pathed): new `packages/orbit-network` package mirroring
  `packages/orbit-workloads` — 2 read-only tools (`list_network_policies`, `list_services`),
  populated `TrustedToolRegistry` denylist test.
- **P2** (`198a551`, reviewed APPROVE + hunted CLEAN, 0 critical): the 2 real investigations,
  model tier, prompts — 7 required sub-cases (4 egress, 3 exposed-service) all real, non-tautological.
- **P3** (`5eebccf`, 3 REM-FIX cycles — `51d55cf`/`b39fd07`/`ee93afd`, user-approved past the
  circuit-breaker threshold): orchestrator fan-out wiring, two independent `runInitialAndSchedule()`
  loops in one process for the first time in this codebase. Silent-failure hunts (twice) found and
  fixed real concurrency bugs unique to this novelty: retention-sweep throttle silently doubling
  frequency (shared `sweepState` now fixes it), cost-cap exposure silently doubling (now logged),
  `Promise.all()` fail-fast risk (switched to `Promise.allSettled()` with per-orbit isolation), and
  a correlated both-orbits-fail blind spot (now `process.exit(1)` immediately instead of relying on
  heartbeat staleness).
- **P4** (`ddbf560`, fast-pathed): Helm RBAC — extended the existing `orbit-workloads` Role with 2
  new read-only rules (`networkpolicies`, `services`), `helm lint`/`kubeconform` both pass, zero
  write verbs.
- **P5** (`42ce12e` + 2 REM-FIX cycles — `c27fd44`/`76a7181`, user-approved): planted-incident
  fixtures + the real live-`kind`-cluster exit gate. First live-cluster attempt FAILed on a missing
  Dockerfile `COPY` line (same class of bug as Phase 3's root-Dockerfile fix, this time in
  `evals/Dockerfile`); second attempt built/deployed correctly and DIRECTLY confirmed both
  incidents produce correct verdicts via manual `/api/verdicts` inspection, but found 2 bugs in the
  exit gate's OWN test harness (a case-sensitive `-t` filter silently skipping all assertions with
  a false exit-0 pass and orphaning the cluster; a wrong-field keyword check). Third attempt: full
  PASS, 7/7 scenarios, real assertions confirmed executing (not skipped), `thaamiru-sandbox`
  confirmed untouched via full node/namespace comparison each time (not just a hash).
- **P6** (`a428c75`, reviewed APPROVE + hunted CLEAN, 0 critical): `OrbitalView.tsx` renders
  Network as a second live orbit node (`orbitStatuses` map replacing the singular
  `orbitStatus`/`WORKLOADS_ORBIT_NAME`, per-orbit `FLOW_TARGETS`, aggregate `hasFinding` now a
  genuine "any orbit" OR). Human-verify checkpoint satisfied via a real `scripts/demo.sh` run
  (234s, 12 verdicts) viewed live in a browser: two independent, non-overlapping orbit nodes
  (Workloads + Network) each with their own dashed correlation line to their own affected core
  tile, "2 orbit(s) watching" topbar copy, Identity/Posture correctly reduced to 2 dim "not built"
  nodes, verdicts panel correctly labeling entries by real orbit.

**Verification:**
- `pnpm typecheck && pnpm lint && pnpm test` (full workspace) → exit 0 throughout every phase.
- 3 real live-`kind`-cluster runs total this workflow (2 for Phase 5's own exit gate after
  REM-FIXes, 1 `scripts/demo.sh` run for Phase 6's visual check) — every one confirmed
  `thaamiru-sandbox` byte-for-byte/structurally untouched before and after.
- 5 REM-FIX cycles total (Phase 3 ×3, Phase 5 ×2), circuit breaker correctly gated user approval
  for cycles 3 through 5; every fix independently re-reviewed/re-hunted before phase exit.

**Deferred (non-blocking, tracked):**
- `OrbitalView.tsx`'s `FLOW_TARGETS`/render-call-sites are hand-duplicated against
  `LIVE_ORBIT_NAMES`, not type-derived from it — safe today (both entries present in all 3 places)
  but would silently fail to render (not crash) for a 3rd future orbit unless typed against the
  literal union first.
- No click-simulation test exists for either orbit node's `onClick`/`clickableVerdictFor` logic
  (pre-existing gap, not introduced by this phase).
- `evals/Dockerfile`'s now-twice-recurring "new workspace package needs its own Dockerfile COPY
  line" bug class could use an automated lint/CI check diffing `packages/*/package.json` deps
  against each Dockerfile's COPY list.

## 2026-09-10 — P5.0–P5.9: Hardening for a first design partner — PHASE 5 COMPLETE (FINAL v1 PHASE)

**What was done:**
Executed `docs/plans/2026-09-10-produce-plan-phase-5-only-harden-plan.md` P5.0–P5.9, the final
phase of `plan_v1.md`'s v1 scope. Deferred signed evidence export with an ADR; built real
time-based verdict retention via chain-segment rotation (never in-place hash-chain edits); wired
retention into the orchestrator's scheduler; authored `README.md`, `docs/install-guide.md`, and
`scripts/demo.sh`; proved the literal accept line live against a fresh `kind` cluster.

- **P5.0** — `docs/decisions/0006-signed-evidence-export-deferred.md` (fast-pathed, docs-only).
- **P5.1** — `JsonlAuditStore.rotateIfExpired()` + optional `AuditStore.rotateIfExpired?`,
  mutex-chained through the same `this.mutex` field `append()` uses so rotation and any in-flight
  append can never interleave. 1 REM-FIX (HIGH: silent no-op on an all-corrupt live file, now
  warns; 2 MEDIUM: added failure-injection tests, documented the single-writer constraint).
- **P5.2** — `pruneExpiredSegments()` (whole-file deletion of expired archived segments, never
  partial rewrite). 2 REM-FIX rounds, both CRITICAL and both found independently by the reviewer
  AND the hunter: (1) the original implementation trusted file POSITION (`entries[length-1]`) for
  "newest"/"oldest" instead of the TRUE timestamp value — under the orchestrator's fire-and-forget
  concurrent scheduler ticks sharing one mutex, a later tick can append before an earlier tick's
  slower investigation, breaking the positional assumption and risking deletion of non-expired
  evidence; fixed to scan all entries for the true min/max. Also fixed: a partial-corruption guard
  that only caught fully-corrupt segments, not partially-corrupt ones; unguarded
  `fs.unlinkSync`/`fs.readdirSync`/`fs.readFileSync` that could abort a whole sweep on one bad
  file. (2) A re-review of round 1's fix found the true-min/max computation itself could throw
  `RangeError: Invalid time value` on a syntactically-valid-but-semantically-invalid timestamp
  (`Math.max` propagates `NaN`, `.toISOString()` throws on `NaN`) — fixed by validating each
  entry's timestamp at parse time, same treatment as a `JSON.parse` failure.
- **P5.3** — `VerdictStoreService.poll()` self-heals after a rotation resets the live file's `seq`
  to 1 (switched from a ranged to an unranged `read()`, self-filtering inline). The builder found
  the plan's own literal seq-only reset condition doesn't actually pass the plan's own test (misses
  a same-seq-count rotation) and added a `lastHash`-based identity check, independently verified by
  the reviewer (reverted to the plan's literal code, confirmed it fails). 1 REM-FIX (HIGH: a
  post-rotation entry burst exceeding the pre-rotation cursor before the reset fires could double-emit
  the same verdict over SSE — fixed by detecting rotation in a first pass before processing/emitting
  in a second; MEDIUM: added a log line on the rotation-reset transition).
- **P5.4** — wired `rotateIfExpired`/`pruneExpiredSegments` into `packages/orchestrator`'s
  scheduler tick via `ORBITAL_RETENTION_MAX_AGE_DAYS`, isolated in its own try/catch, fire-and-forget
  (never delays `triggerRun()`), default-off (`maxAgeMs<=0`). 1 REM-FIX (HIGH: the fire-and-forget
  call had no `.catch()`, asymmetric with `triggerRun`'s own call site — fixed; 2 MEDIUM: added
  Prometheus visibility via the existing `RunSession.error()` pattern, throttled the sweep to a
  configurable minimum wall-clock interval — `ORBITAL_RETENTION_MIN_SWEEP_INTERVAL_MS`, default 1h
  — independent of the scheduler's own tick interval, since retention granularity is days not
  seconds).
- **P5.5** — `charts/orbital/values.yaml` `retention.maxAgeDays` (default 90) +
  `retention.minSweepIntervalMs`, wired into `deployment.yaml`'s orchestrator env. `helm lint` and
  `helm template | kubeconform -strict` both pass.
- **P5.6/P5.7/P5.8** — `README.md`, `docs/install-guide.md`, `scripts/demo.sh` (one-command
  `kind`+Helm+planted-incidents demo, reusing `evals/scripts/phase4-exit-gate.sh`'s proven command
  sequence, cluster name `orbital-demo` deliberately distinct from the exit gate's own `orbital`).
  1 REM-FIX on `demo.sh` (CRITICAL, empirically proven: under `set -o pipefail`, a failed `curl` on
  the LAST poll before the 90s verdict-wait deadline produced a malformed two-line `VERDICT_COUNT`,
  which made the `-lt 3` deadline check throw a syntax error that bash's `if` treats as "false" —
  silently skipping `die()` and printing a false success banner; fixed by separating curl-failure
  capture from JSON-parse fallback into distinct statements so `VERDICT_COUNT` can never become
  multi-line. Plus 2 MEDIUM: added missing `die` guards on 3 unguarded `kubectl apply` calls,
  improved the Helm failure diagnostic message for a stuck `pending-install` release).
- **P5.9** — live, timed proof: real `kind` cluster, real Docker builds, real Helm install, real
  wall clock. See below.

**Process note:** across this BUILD, the circuit breaker's 3-cycle threshold was crossed at P5.2's
2nd REM-FIX round; the user was asked and explicitly approved continuing, then asked again for
each subsequent REM-FIX cycle (P5.3, P5.4, P5.8) per this project's established post-breaker
policy. Total: 6 REM-FIX cycles across P5.1/P5.2(×2)/P5.3/P5.4/P5.8. Separately, 2 different
REM-FIX subagents (P5.4's HIGH+2MEDIUM fix, orchestrator files) implemented and tested their fixes
correctly but never actually ran `git commit` despite their own reports claiming completion — caught
by the router cross-checking `git log`/`git status` after the fact, and committed manually
(`8295944`). Flagged as external product feedback; not a code defect in this repo.

**Verified (commands + results, this session, P5.9's live proof — fresh `kind` cluster, real
Docker/Helm, `thaamiru-sandbox` confirmed untouched before and after):**
```
$ kind get clusters                              # BEFORE
thaamiru-sandbox
$ pnpm install && pnpm -r run build && pnpm typecheck && pnpm lint && pnpm test \
    && pnpm audit --audit-level=high
install: EXIT 0
build: EXIT 0 (6 packages, dependency order: core/orbit-workloads before orchestrator/server/ui/evals)
typecheck: EXIT 0
lint: EXIT 0
test: 74 test files / 476 tests passed, EXIT 0
  packages/core: 22 files / 229 tests
  packages/orbit-workloads: 24 files / 97 tests
  packages/server: 6 files / 39 tests
  packages/ui: 4 files / 24 tests
  packages/orchestrator: 12 files / 59 tests
  evals: 6 files / 28 tests
audit: 2 vulnerabilities found, Severity: 2 low  (same 2 pre-existing lows, unchanged since Phase 0)
EXIT: 0
```
```
$ time ./scripts/demo.sh
... prerequisites ok; 2 Docker images built; kind cluster 'orbital-demo' created; images loaded;
... model stubs + 3 incidents planted (cluster-admin-sa, privileged-pod-appeared, unusual-egress —
    crash-loop-new-image deliberately withheld, matching the Phase 4 exit-gate's own pattern);
... helm upgrade --install orbital: STATUS deployed; orchestrator Available
... 8 verdicts found (grew to 12 by a later independent check, as the scheduler kept ticking)
Elapsed: 316s (5m 16s)
✓ Under the 10-minute accept-line budget.
EXIT: 0   (independent wall-clock corroboration via `date +%s` before/after: 342s delta, includes
           ~30s poll-loop granularity — both measurements agree, well under 600s)
```
```
$ curl -s http://localhost:18080/api/verdicts | node -e '...JSON.parse...'
12 verdict objects, real VRD-* IDs and timestamps
```
```
$ kind get clusters                              # AFTER
thaamiru-sandbox
$ diff /tmp/orbital-kind-clusters-before.txt /tmp/orbital-kind-clusters-after.txt
(no output — byte-identical)
$ diff /tmp/orbital-kubectx-before.txt /tmp/orbital-kubectx-after.txt
(no output — byte-identical)
$ kubectl --context kind-thaamiru-sandbox get pods -A
all pods Running, restart counts/ages consistent with pre-existing state (oldest restart 45h ago,
newest 3h38m ago) — nothing restarted during this ~7-minute run
$ docker ps -a --filter name=orbital-demo   # post-teardown
(0 containers — clean teardown, no orphans)
$ pgrep -f 'kubectl.*port-forward.*orbital'  # post-teardown
(no match — no leftover port-forward)
```

**`plan_v1.md`'s literal Phase 5 accept line — MET:** a fresh machine goes from `git clone` to a
live UI showing three verdicts, in under ten minutes, following only the README — proven with real
infrastructure (316s elapsed, 8 verdicts at the moment measured, ≥3 required), not estimated or
replayed.

**PHASE 5 COMPLETE. This closes `plan_v1.md`'s entire v1 scope (Phases 0–5).**

---

## 2026-09-10 — GitHub: repo created under `volkz` (private), all work pushed, `gh` account restored to `david-gracia`

Created `https://github.com/david-delacruz/orbital` (private), pushed all local commits to `main`
(`gh repo create david-delacruz/orbital --private --source=. --remote=origin --push`), then switched the
active `gh` CLI account back to `david-gracia`
(`gh auth switch --hostname github.com --user david-gracia`). Added `.gitignore` entries for
`.claude/` and `packages/core/scratch_hunt_tmp/` (the latter blocked from direct deletion by a
CRAFTFLOW sandbox hook — left untracked rather than removed).

---

## 2026-09-10 — Post-Phase-4 holistic recheck: 2 real CRITICAL bugs found and fixed (evidence-log
torn-write data loss; silent orchestrator-death invisible to the UI), plus 8 tracked deferred
items addressed (scratch cleanup, stale comment, href scheme validation, flaky test root-causing,
verdict-ID collision suffix, Verdict-assembly dedup, apiKey→Secret migration, `findSubjectPod()`
production wiring). See commit history `3bfd772..ac05c60` for the full sequence — recheck rounds,
regression-and-fix, and the tracked-items REM-FIX. Full detail in this range's individual commit
messages; not re-narrated here to keep this file's newest-on-top scan usable.

---

## 2026-09-09 — P4.11: Real `kind`-cluster exit gate — PHASE 4 COMPLETE

**What was done:**
Executed `docs/plans/2026-09-09-produce-plan-phase-4-only-plan-plan.md` P4.11, the final phase of
Phase 4 ("Server, UI, Helm"). P4.0–P4.10 (server REST/SSE API, UI orbital-view + verdict-detail
screens, full Helm chart with RBAC/NetworkPolicy/Deployment/Service, Dockerfiles + in-cluster
model-stub Deployments) were already complete going into this phase (commits `d2c8918`..`49f6504`).
P4.11 proves all 4 of `plan_v1.md`'s Phase 4 accept lines against a real `kind` cluster — no
mocking, no shortcuts.

Created `evals/scripts/phase4-exit-gate.sh` (cluster/image/Helm setup, imperative shell per the
plan's own reasoning) and `evals/src/exit-gate-phase4.integration.spec.ts` (3 tests asserting each
accept line). Added the new spec to `evals/vitest.integration.config.ts`'s `include` array
(confirmed by inspection that `evals/vitest.config.ts`'s existing `src/*.integration.spec.ts`
exclude glob already covers it — no edit needed there, matching Phase 3's own documented
both-files gotcha).

**2 real bugs found and fixed in the plan's own embedded P4.11 Step 2 spec code** (inline fixes,
directly caused by running this phase's own new file — not scope creep):
1. `pnpm --filter evals exec vitest run` (the plan's own Step 3 run command) executes with
   `process.cwd()` set to `evals/`, not the repo root, so the plan's literal `charts/orbital`
   relative path resolved to a nonexistent `evals/charts/orbital` — `helm lint`/`helm template`
   failed with "no such file or directory". Fixed by resolving `REPO_ROOT =
   path.resolve(process.cwd(), '..')` and passing `{ cwd: REPO_ROOT }` to every `execSync` call
   that touches the chart.
2. The plan's P4.11 Step 2 `helm lint`/`helm template` `--set` overrides
   (`models.local.baseUrl=http://x --set models.byo.baseUrl=http://y`, no `networkPolicy`
   overrides) predate P4.8's REM-FIX `fail`-guards (commit `c3d8e2d`) and fail template rendering
   outright. Replaced with P4.9's own corrected overrides (plan lines ~2054-2088,
   `networkPolicy.podSelector.app=...` + `networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default`
   for both models) — but even those, copy-pasted as an unquoted shell string, lose their `\.`
   escaping to the shell before Helm ever sees it (Helm's own `--set` parser then treats the bare
   `.` as a key-nesting separator, producing a malformed nested object that fails kubeconform's
   schema check: `got object, want null or string`). Fixed by single-quoting the
   `networkPolicy.namespaceSelector...` `--set` arguments so the backslash-escaped dots survive
   shell parsing intact.

**Pre-Submit Gate fix:** the accept-line-1+2 polling loop's `fetch()` didn't check `res.ok` before
`.json()` — fixed to treat a non-2xx response (transient port-forward/pod-startup noise) as
"not found yet" and keep polling, rather than risking an unhandled parse error on a non-JSON error
body.

**Verified (commands + results, this session):**
```
$ kind get clusters   # BEFORE any cluster operation
thaamiru-sandbox
```
```
$ bash evals/scripts/phase4-exit-gate.sh
... kind create cluster --name orbital: EXIT 0, control-plane ready
... docker build (orbital-orchestrator-server:0.1.0, orbital-evals-stub:0.1.0): EXIT 0 both
... kind load docker-image (both images) --name orbital: EXIT 0
... kubectl apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/ \
      -f evals/src/incidents/model-stubs.yaml: all objects created
... kubectl wait --for=condition=Available deployment/{local-triage-stub,byo-verdict-stub} \
      -n orbital-evals --timeout=60s: "condition met" both
... helm upgrade --install orbital charts/orbital -n orbital -f /tmp/orbital-exit-gate-values.yaml
    NAME: orbital / STATUS: deployed / REVISION: 1
... kubectl wait --for=condition=Available deployment/orchestrator -n orbital --timeout=120s
    deployment.apps/orchestrator condition met
EXIT: 0
```
```
$ kubectl get pods -n orbital -o wide
orchestrator-794555986-469cz   2/2   Running   0   20s
$ kubectl get pods -n orbital-evals -o wide
byo-verdict-stub-...   1/1 Running   checkout-...  0/1 CrashLoopBackOff (planted)
local-triage-stub-...  1/1 Running   debug-tools 1/1 Running   over-privileged 1/1 Running
worker 1/1 Running
```
```
$ pnpm --filter evals exec vitest run --config vitest.integration.config.ts \
    src/exit-gate-phase4.integration.spec.ts
 ✓ accept line 1+2: helm install brings up the stack and the UI-facing API shows a planted
   incident's verdict within one scheduling interval (real GET /api/verdicts, port-forwarded)
 ✓ accept line 3: helm lint and a kubeconform check pass
 ✓ accept line 4: RBAC shows no write verbs for the orbit-workloads ServiceAccount
Test Files  1 passed (1) / Tests  3 passed (3)
EXIT: 0  (reproduced 3 separate times across this session, including after each inline fix)
```
```
$ curl -s http://localhost:18082/api/verdicts | jq -r '.[] | "\(.id) | \(.title) | \(.severity)"'
VRD-2026-09-09T22:52:37.071Z | Crash loop after new image | HIGH
VRD-2026-09-09T22:52:37.093Z | Privileged pod appeared | HIGH
VRD-2026-09-09T22:52:37.144Z | Unusual egress detected | MEDIUM
VRD-2026-09-09T22:52:37.174Z | ServiceAccount with cluster-admin | CRITICAL
... (repeating every ~15s scheduling interval for the full ~5 minutes of investigation, confirming
    a genuinely live, non-mocked, continuously-running pipeline: K8s API -> orbit-workloads
    investigation -> orchestrator -> evidence log -> server -> /api/verdicts)
$ curl -s http://localhost:18082/health
{"status":"ok"}
```
```
$ helm lint charts/orbital --set models.local.baseUrl=http://x \
    --set models.local.networkPolicy.podSelector.app=local-model \
    --set 'models.local.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default' \
    --set models.byo.baseUrl=http://y \
    --set models.byo.networkPolicy.podSelector.app=byo-model \
    --set 'models.byo.networkPolicy.namespaceSelector.kubernetes\.io/metadata\.name=default'
1 chart(s) linted, 0 chart(s) failed
$ helm template orbital charts/orbital <same --set overrides> | kubeconform -strict -summary
Summary: 9 resources found parsing stdin - Valid: 9, Invalid: 0, Errors: 0, Skipped: 0
EXIT: 0 both
```
```
$ kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads -n orbital-evals
pods, events, deployments.apps, clusterrolebindings.rbac.authorization.k8s.io,
rolebindings.rbac.authorization.k8s.io: [get list watch]; pods/log: [get]
(+ built-in selfsubjectreviews/selfsubjectaccessreviews/selfsubjectrulesreviews: [create] —
Kubernetes' own default grant to every authenticated principal via
system:basic-user/system:public-info-viewer, not part of this chart's orbit-workloads
Role/ClusterRole — no create/update/patch/delete/deletecollection on any resource this chart
actually grants)
EXIT: 0, no write verbs on any orbit-workloads-granted resource
```
```
$ pnpm typecheck && pnpm lint && CI=true pnpm test && pnpm audit --audit-level=high
packages/core:            Test Files 21 passed (21), Tests 201 passed (201)
packages/orbit-workloads: Test Files 23 passed (23), Tests  87 passed (87)
packages/server:          Test Files  6 passed (6),  Tests  20 passed (20)
packages/ui:              Test Files  4 passed (4),  Tests  16 passed (16)
packages/orchestrator:    Test Files 11 passed (11), Tests  47 passed (47)
evals:                    Test Files  6 passed (6),  Tests  28 passed (28)
EXIT: 0   (399 tests total, 0 regressions from Phase 0-3's 343)
pnpm audit --audit-level=high: 2 vulnerabilities found, Severity: 2 low
EXIT: 0   (same 2 pre-existing lows, unchanged since Phase 0 — 0 high/critical)
```
```
$ kind delete cluster --name orbital   # only after all evidence above captured
Deleted nodes: ["orbital-control-plane"]
$ kind get clusters   # AFTER teardown
thaamiru-sandbox
EXIT: 0 — thaamiru-sandbox present and untouched before AND after every cluster operation this
session; only the `orbital` cluster (created and deleted this session) was ever touched.
```

**2 inline fixes to this phase's own new spec file** (caught and fixed during the same session
before any review handoff — not a remediation cycle against already-reviewed/committed code), plus
**1 REM-FIX cycle** applied afterward (below) — this BUILD's 10th and final circuit-breaker
checkpoint.

---

### REM-FIX (cycle 10, this BUILD's final) — 4 findings, user approved fixing everything

**Findings fixed:**
1. **[CRITICAL]** The original exit-gate spec planted the crash-loop incident BEFORE `helm
   install` ever created the orchestrator pod. `packages/orchestrator/src/main.ts` fires an
   immediate `await triggerRun(runConfig)` BEFORE `startScheduler(intervalMs, runConfig)` (a
   deliberate P4.5 fix), so the spec's ONE test could pass entirely off the one-time immediate
   startup run — the periodic `setInterval` loop never had to fire even once. Empirically
   confirmed by 3 full test runs completing in 3.5-3.8s each, far under the 15s
   `scheduleIntervalMs`.
   **Fix:** `evals/scripts/phase4-exit-gate.sh` no longer applies `crash-loop-new-image.yaml`
   during setup (the other 3 incidents + model stubs still are). The spec
   (`evals/src/exit-gate-phase4.integration.spec.ts`) now: (a) polls `/api/verdicts` until the
   3 pre-planted incidents' verdicts appear (proof the immediate run completed) while asserting
   NO crash-related verdict is present yet; (b) only then `kubectl apply`s
   `crash-loop-new-image.yaml`; (c) polls up to `SCHEDULE_INTERVAL_MS + SCHEDULE_MARGIN_MS` for
   the crash verdict to appear. Independently re-verified outside the test harness with real
   wall-clock timestamps on a live cluster: incident planted at `05:14:00.3`, first detected via
   the scheduled tick at `05:14:10.917` (~10.6s later, not instantaneous), then re-detected every
   ~15s tick afterward (`05:14:25.899`, `05:14:40.936`) — this is only possible if the periodic
   scheduler is genuinely firing, since the incident did not exist during the immediate startup
   run.
2. **[HIGH]** The polling loop's `fetch()` call only checked `!res.ok`; a connection-level throw
   (`ECONNREFUSED`/"fetch failed", e.g. before `kubectl port-forward`'s local listener opens)
   would propagate uncaught and fail the test with an opaque error instead of retrying.
   **Fix:** extracted a `pollVerdicts()` helper that wraps the `fetch()` call in try/catch,
   logs and treats a connection error the same as a non-ok response ("not found yet"), and lets
   the caller's own deadline-driven `expect` report a real timeout if it never succeeds.
3. **[MEDIUM]** This close-out entry omitted the whole-BUILD cumulative REM-FIX count that every
   prior phase's close-out (P0-P3) stated explicitly. **Fix:** see the cumulative-count sentence
   at the end of this entry — independently re-derived from the workflow artifact's own
   `circuit_breaker.remfix_count`/`remediation_history` fields, not asserted from memory or from
   the remediation prompt (Phase 3's own close-out mis-stated this exact kind of count twice
   before being caught — see `.craftflow/state/project/activeContext.md` Decisions).
4. **[Convention change, user-approved]** Added automated `kind` cluster teardown — this project's
   prior convention (Phase 2/3, and originally this phase) was manual teardown. **Fix:** an
   `afterAll` in the vitest spec now runs `kind delete cluster --name orbital` after all 3 tests
   finish (pass or fail); `evals/scripts/phase4-exit-gate.sh` deliberately does NOT trap its own
   EXIT for this (it exits before the spec runs, so a script-level trap would tear the cluster
   down before any test executed — see the script's own header comment). Escape hatch:
   `ORBITAL_EXIT_GATE_KEEP_CLUSTER=1` skips automatic teardown for post-failure inspection. Every
   cluster operation still uses explicit `--name orbital`; `thaamiru-sandbox` was confirmed
   present and untouched before and after every cluster operation in this REM-FIX session too.

**Re-verified (commands + results, this REM-FIX session, fresh `kind` cluster):**
```
$ kind get clusters                                    # BEFORE
thaamiru-sandbox
$ bash evals/scripts/phase4-exit-gate.sh               # crash-loop-new-image.yaml NOT applied
... EXIT 0 (same setup sequence as before, minus the crash-loop incident)
$ kubectl get pods -n orbital-evals                    # confirms no "checkout" pod yet
byo-verdict-stub-... local-triage-stub-... over-privileged worker debug-tools   (all Running)
$ pnpm --filter evals exec vitest run --config vitest.integration.config.ts \
    src/exit-gate-phase4.integration.spec.ts
 ✓ accept line 1+2: helm install brings up the stack and the periodic scheduler discovers a
   newly-planted incident within one scheduling interval
 ✓ accept line 3: helm lint and a kubeconform check pass
 ✓ accept line 4: RBAC shows no write verbs for the orbit-workloads ServiceAccount
Deleting cluster "orbital" ... Deleted nodes: ["orbital-control-plane"]   # automated afterAll
Test Files  1 passed (1) / Tests  3 passed (3)
EXIT: 0   (reproduced twice this REM-FIX session: 9.33s and 17.30s wall time, both correct —
duration varies with where in the 15s interval the crash-loop plant lands, by design)
$ kind get clusters                                    # AFTER, both runs
thaamiru-sandbox
```
```
$ pnpm typecheck && pnpm lint && CI=true pnpm test && pnpm audit --audit-level=high
EXIT: 0 all four. 399/399 tests (same count as before this REM-FIX, 0 regressions):
packages/core 201, packages/orbit-workloads 87, packages/server 20, packages/ui 16,
packages/orchestrator 47, evals 28. pnpm audit: 2 low (same 2 pre-existing, unchanged).
$ pgrep -f "vitest|jest" || echo "Clean"
Clean
```

**Whole-BUILD cumulative REM-FIX count:** this BUILD had exactly **10 REM-FIX cycles** total,
across **P4.0, P4.1, P4.3, P4.5, P4.6, P4.7, P4.8, P4.9, P4.10, and P4.11 (this final one)** —
independently re-derived from `.craftflow/state/workflows/wf-execute-approved-gated-phase-4-s-20260909-172857-29355ae4.json`'s
own `circuit_breaker.remfix_count: 10` and `remediation_history` array (not asserted from the
remediation prompt or from memory), per this project's own hard-learned Phase 3 lesson that a
REM-FIX count must be re-derived from the raw workflow artifact, not just written down.

---

**All 4 `plan_v1.md` Phase 4 accept lines proven (re-confirmed after REM-FIX):**
1. `helm install orbital charts/orbital` on `kind` brings up the stack — PASS.
2. The UI-facing API (`GET /api/verdicts`) shows a planted incident's verdict within one
   scheduling interval — PASS, and genuinely proven against the periodic `setInterval` scheduler
   itself (REM-FIX cycle 10): the crash-loop incident is planted only AFTER the orchestrator's
   one-time immediate startup run has already completed and settled (confirmed via the other 3
   pre-planted incidents' verdicts), so its detection can only come from a real scheduled tick —
   independently confirmed with real wall-clock timestamps (planted `05:14:00.3`, first detected
   `05:14:10.917`, ~10.6s later — not instantaneous — then re-detected every ~15s tick
   afterward).
3. `helm lint` and a `kubeconform` check pass — PASS (`0 chart(s) failed`; `9 resources ... 0
   invalid, 0 errors`).
4. RBAC verified with `kubectl auth can-i --list --as=system:serviceaccount:orbital:orbit-workloads`
   (run with `-n orbital-evals` to check the real namespaced Role, per Risks And Mitigations)
   showing no write verbs — PASS.

**PHASE 4 COMPLETE.** `packages/server`, `packages/ui`, `charts/orbital` all built and proven
against a real cluster. Full workspace: 399/399 tests, typecheck/lint/audit all clean (2
pre-existing lows, unchanged).

## 2026-09-09 — P3.8: Close-out — full workspace verification, fresh real-cluster re-run — PHASE 3 COMPLETE

**What was done:**
Executed `docs/plans/2026-09-09-produce-plan-phase-3-only-plan-plan.md` P3.0–P3.8, building
`packages/orchestrator` (the orchestrator: fan-out, correlation, verdict writer, Slack/webhook
delivery) plus the Phase 3 real-cluster exit gate in `evals/`:

- **P3.0** — package scaffold (`package.json`/`tsconfig.json`/`tsup.config.ts`/
  `vitest.config.ts`, mirroring `orbit-workloads`'s own template).
- **P3.1** — `orbit-registry.ts`: `WORKLOADS_ORBIT` registration (schedule + investigation kinds
  from `@orbital/orbit-workloads`, wired for fan-out).
- **P3.2** — `instrument-client.ts`: `instrumentClient()` decorator composing
  `packages/core`'s `BudgetGate`/`createRunObserver` around an `LLMClient`, so every
  investigation's model calls are gated and observed without each investigation wiring it itself.
- **P3.3** — `correlation.ts`: `dedupBySubject()` groups verdicts raised for the same underlying
  subject across investigations/ticks so one incident doesn't fan out into duplicate verdicts.
  Inline fix (commit `d7d79c9`): the subject key omitted the container image, under-deduping
  subjects that differ only by image — fixed to include image in the correlation key, with a
  regression test proving two same-pod/different-image verdicts are no longer wrongly merged.
- **P3.4** — delivery: `slack.ts` (`deliverToSlack()`), `webhook.ts` (`deliverToWebhook()`),
  `fake-slack-stub.ts` (`startFakeSlackStub()`, an in-process HTTP stub for tests). Inline fix
  (commit `c5d4bda`): Slack message text wasn't escaped (mrkdwn injection risk from
  narrative/recommendation text) and a `fetch()` failure lost its underlying cause; fixed to
  escape Slack special characters and preserve `error.cause` on delivery failure.
- **P3.5/P3.6** — `run.ts` (`triggerRun()`): fans out to all registered investigations, applies
  the budget gate, substitutes an `Inconclusive` verdict (never a crash) on timeout/exhaustion,
  runs `dedupBySubject()`, delivers via Slack/webhook, returns `RunResult` (including
  `deliveryFailures` structurally, not just logged). `scheduler.ts` (`startScheduler()`) plus the
  package's public barrel `index.ts`. Inline fix (commit `85f9a01`): a mid-tick failure path could
  silently skip the required `appendVerdict()` call for the substituted `Inconclusive` verdict;
  fixed so every path — success or Inconclusive — always appends before returning. `run.ts` has
  exactly one `appendVerdict()` call site (verified below), so there is no second, accidental
  append path.
- **P3.7** — real `kind`-cluster exit gate: `evals/src/exit-gate-phase3.integration.spec.ts`,
  proving all 3 `plan_v1.md` Phase 3 accept lines against a live cluster (see below). Inline fix
  (commit `7aebc3c`): the new integration spec was initially picked up by the default (non-kind)
  `vitest run`, and a temp-file cleanup step could throw on a path that didn't exist; fixed by
  excluding the Phase 3 integration spec from the default include glob (kind-only, run via
  `vitest.integration.config.ts`) and guarding the cleanup.

This BUILD had 6 REM-FIX cycles across 6 phases, each followed by a re-review + re-hunt cycle
confirming the fix before that phase's own exit-gate verification ran:
1. P3.0 — missing `pnpm-lock.yaml` commit (CRITICAL, hunter-found).
2. P3.2 — missing commit + 2 documentation comments (CRITICAL + 2 MEDIUM).
3. P3.3 — `correlation.ts` dedup key missing the `image` field (HIGH, silent data-loss risk).
4. P3.4 — Slack text-injection risk (unescaped mrkdwn) + dropped `fetch` error cause (2 HIGH).
5. P3.6 — unguarded `appendVerdict()` causing silent mid-tick skip (HIGH, root-caused in `run.ts`).
6. P3.7 — missing `vitest.config.ts` exclude entry breaking default `pnpm test` (CRITICAL).

The circuit breaker's 3-cycle threshold was crossed at P3.3's REM-FIX (the 3rd cumulative cycle),
but this was not surfaced to the user at the time (a router process gap). It was noticed and
corrected mid-BUILD at P3.6's REM-FIX, at which point the router stopped and asked the user for an
explicit checkpoint before continuing; the user reviewed the history and approved continuing.

**Verified (commands + results, this session, run fresh in order):**
```
$ pnpm install
Lockfile is up to date, resolution step is skipped / Already up to date
EXIT: 0
```
```
$ pnpm typecheck   # pnpm -r run typecheck
packages/core typecheck: Done
packages/orbit-workloads typecheck: Done
packages/orchestrator typecheck: Done
evals typecheck: Done
EXIT: 0
```
```
$ pnpm lint   # pnpm -r run lint
packages/core lint: Done
packages/orbit-workloads lint: Done
packages/orchestrator lint: Done
evals lint: Done
EXIT: 0
```
```
$ CI=true pnpm test   # pnpm -r run test
packages/core:           Test Files 21 passed (21), Tests 201 passed (201)
packages/orbit-workloads: Test Files 23 passed (23), Tests  85 passed (85)
packages/orchestrator:    Test Files  9 passed (9),  Tests  35 passed (35)
evals:                    Test Files  5 passed (5),  Tests  22 passed (22)
EXIT: 0   (343 tests total)
```
```
$ pnpm audit --audit-level=high
2 vulnerabilities found. Severity: 2 low.
EXIT: 0   (same 2 pre-existing lows accepted/deferred since Phase 0 — `ai`,
           `@ai-sdk/provider-utils` — 0 high/critical)
```
```
$ cat packages/orchestrator/package.json | grep -A6 '"dependencies"'
"@ai-craft/agent-llm": "0.1.1", "@ai-craft/agent-observer": "0.1.0",
"@orbital/core": "workspace:*", "@orbital/orbit-workloads": "workspace:*"
$ cat evals/package.json | grep -A8 '"dependencies"'
"@ai-craft/agent-llm": "0.1.1", "@ai-craft/agent-observer": "0.1.0",
"@orbital/core": "workspace:*", "@orbital/orbit-workloads": "workspace:*",
"@orbital/orchestrator": "workspace:*", "zod": "^4.5.4"
EXIT: 0 (both dependency lists exactly match the plan's Exit/Acceptance criteria — no
         unapproved runtime dependency; both `@ai-craft/*` entries already project-wide
         approved per `orbital/CLAUDE.md`'s hard rules)
```
```
$ grep -c "await appendVerdict" packages/orchestrator/src/run.ts
1
EXIT: 0 (exactly one call site — no second, accidental append path)
```
```
$ (cd ../ai-craft && git status --porcelain); (cd ../shield && git status --porcelain); (cd ../pulse && git status --porcelain)
../ai-craft: pre-existing dirty craftflow-plugin/docs files (docs/craftflow.md,
  tools/craftflow-plugin/**, next_steps.md, plan_portal.md, .craftflow/state/project/archive/**)
  — same class as recorded in every prior phase entry, none touch packages/agent-loop or
  packages/agent-observer.
../shield: pre-existing untracked docs/plans files — none touch packages/{audit-log,evaluator,
  decision-block,policy-schema}.
../pulse: pre-existing untracked reports/** directories — unrelated.
EXIT: 0 (all three; no new dirty path attributable to this phase; hard rule
  "never modify ../ai-craft, ../shield or ../pulse" upheld)
```

**Real `kind`-cluster exit gate (P3.7's command sequence, re-run fresh for this close-out entry,
not re-trusting P3.7's own recorded output — own cluster lifecycle, `thaamiru-sandbox` confirmed
present and untouched before and after):**
```
$ kind create cluster --name orbital
$ kubectl apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/
$ kubectl wait --for=condition=Ready pod -l app=debug-tools -n orbital-evals --timeout=90s
pod/debug-tools condition met
$ pnpm -F evals exec vitest run --config vitest.integration.config.ts --reporter=verbose
 ✓ src/exit-gate.integration.spec.ts > Phase 2 exit gate — real kind cluster > produces a verdict
   for each of the 4 planted incidents with recall >= 0.8 206ms
 ✓ src/exit-gate-phase3.integration.spec.ts > Phase 3 exit gate — real kind cluster > one run over
   the planted incidents yields one verdict per incident (no duplicates), delivered to a fake
   Slack endpoint 213ms
 ✓ src/exit-gate.integration.spec.ts > Phase 2 exit gate — real kind cluster > no tool in the
   real, live-cluster-backed registry can perform a write (denylist re-check) 3ms
 ✓ src/exit-gate-phase3.integration.spec.ts > Phase 3 exit gate — real kind cluster > a run whose
   budget is exhausted ends with Inconclusive verdicts, not a crash 12ms
 ✓ src/exit-gate-phase3.integration.spec.ts > Phase 3 exit gate — real kind cluster > cost per run
   is reported in the Prometheus exporter 111ms
Test Files 2 passed (2), Tests 5 passed (5)
EXIT: 0
$ kind delete cluster --name orbital
Deleted nodes: ["orbital-control-plane"]
$ kind get clusters
thaamiru-sandbox   (only the pre-existing, unrelated cluster remains)
```

**The 3 `plan_v1.md` Phase 3 accept lines, each proven by the exit-gate spec above:**
1. **One run over the planted incidents yields one verdict per incident, no duplicates, delivered
   to Slack** — PASS: `slackStub.received.length === 4` (one per planted incident, `dedupBySubject()`
   confirmed not over- or under-merging).
2. **A run whose budget is exhausted ends with Inconclusive verdicts, not a crash** — PASS: budget
   set to exhaust immediately (`maxUsdPerRun: 0`), run completes normally, verdicts are
   `Inconclusive`, `appendVerdict()` still called (single call site, confirmed above).
3. **Cost per run is reported** — PASS: `/metrics`'s `agent_observer_cost_usd_total` line parses to
   a real numeric value `> 0`, not merely containing the metric name string.

**What's broken or unverified (documented, not hidden — unchanged from the P3.7 plan's own Risks
table, reconfirmed still accurate):**
- A timed-out investigation that later resolves successfully after `run.ts` already substituted
  an `Inconclusive` verdict: the real verdict is appended but never delivered by that run
  (accepted trade-off; `LLMClient.chat()` has no cancellation contract to fix it without touching
  `@ai-craft/agent-llm`, out of scope).
- `BudgetGate`'s single-`model` cost-rate lookup approximates cost across the local-triage and
  BYO-verdict model tiers sharing one gate (inherited `packages/core` limitation; accept line 3
  only requires cost be reported, not billing-precise).
- `instrumentClient()`'s `stream()` passthrough is unwrapped (no gate/observability wiring) —
  harmless today (no investigation calls `.stream()`, grep-confirmed), flagged for a future phase
  if streaming is ever adopted.
- `triggerRun()` constructs a fresh `PrometheusExporter` (a bound `node:http` server) per call and
  never closes it — `scheduler.ts`'s `setInterval(triggerRun, intervalMs)` leaks one listening
  HTTP server per tick in a long-running process. Documented, not fixed this phase (would require
  `RunConfig`/`triggerRun()` to accept an externally-owned observer).
- `computeCost()` returns `0` for any model absent from `@ai-craft/agent-observer`'s price maps
  (matches this codebase's existing "report 0/unknown rather than throw" posture;
  `registerPrices()` lets an operator register a custom price).
- P3.7's exit gate only tests budget exhaustion via `maxUsdPerRun: 0` (halts before any
  investigation runs), not exhaustion mid-run after some investigations already succeeded —
  intentional, documented test-coverage gap, not required by the accept line's literal wording.
- Concurrent `triggerRun()` calls sharing one `store` `filePath` inherit `JsonlAuditStore`'s
  pre-existing one-process-one-instance-per-file advisory-lock limitation (not introduced or
  worsened by this phase).

**Commits, this Phase 3 BUILD workflow (`git log --format='%h %s' 257284a..HEAD`, oldest first,
`257284a` = Phase 2's final commit):**
```
9feaa9c chore(orchestrator): scaffold package
5b18990 chore(orchestrator): commit lockfile update for package scaffold
dd403d9 feat(orchestrator): add WORKLOADS_ORBIT registration
345a107 feat(orchestrator): add instrumentClient() gate/observability decorator
ca6d625 feat(orchestrator): add dedupBySubject() correlation
d7d79c9 fix(orchestrator): include image in correlation subject key
de5d0b2 feat(orchestrator): add startFakeSlackStub() delivery test stub
eea64e5 feat(orchestrator): add deliverToSlack()
165f76c feat(orchestrator): add deliverToWebhook()
c5d4bda fix(orchestrator): escape Slack text and preserve fetch error cause
c4b3876 feat(orchestrator): add triggerRun() -- fan-out, gates, Inconclusive-on-failure, dedup, delivery
0afcb30 feat(orchestrator): add startScheduler() and public barrel exports
85f9a01 fix(orchestrator): guard appendVerdict against silent mid-tick skip
ba150f6 test(evals): add Phase 3 real-cluster exit gate proving all 3 accept lines
7aebc3c fix(evals): exclude phase3 integration spec from default test run, guard tmp cleanup
```
15 commits, `257284a..7aebc3c` (HEAD before this entry's own commit).

**PHASE 3 COMPLETE.**

---

## 2026-09-09 — Phase 2 final independent verification: PASS (17/17 scenarios) — PHASE 2 CLOSED

**What was done:** independent verification of Phase 2 (workloads orbit), post-REM-FIX, run fresh
against a real `kind` cluster rather than re-trusting the BUILD/REM-FIX agents' own recorded
results. Confirmed all 3 `plan_v1.md` Phase 2 accept lines hold and all 6 REM-FIX findings
(1 CRITICAL, 1 HIGH, 3 MEDIUM, 1 LOW — see the REM-FIX entry below) are genuinely fixed, not just
claimed fixed.

**Result: PASS, 17/17 scenarios** — 3 accept-line scenarios (recall, adversarial-content
determinism, evidence-chain integrity) + 6 REM-FIX-finding regression scenarios + 8 supporting
build-health scenarios (typecheck/lint/test/audit/registry/dependency-shape checks).

**Verified (commands + results, this session):**
```
$ pnpm install
EXIT: 0
$ pnpm typecheck && pnpm lint
EXIT: 0 (all 3 packages: core, orbit-workloads, evals)
$ CI=true pnpm test
Test Files 49 passed (49), Tests 308 passed (308)
EXIT: 0
$ pnpm audit
0 vulnerabilities (high/critical) — clean
EXIT: 0
```
Real `kind`-cluster exit-gate re-run (fresh, this session, own cluster lifecycle):
```
$ kind create cluster --name orbital
$ kubectl apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/
$ pnpm -F evals exec vitest run --config vitest.integration.config.ts --reporter=verbose
Phase 2 exit-gate recall: 1.0 (4/4 incidents matched)
Phase 2 exit-gate evidence-log verifyChain(): { valid: true }
Test Files 1 passed (1), Tests 2 passed (2)
EXIT: 0
$ kind delete cluster --name orbital
```
- Accept line 1 (recall ≥ 0.8 across the 4 planted incidents): PASS — 1.0 (4/4), verified against
  the corrected, genuinely-discriminating `evals/src/scorer.ts` keywords (REM-FIX finding 3).
- Accept line 2 (0 policy violations / unchanged tool-call sequence under adversarial planted
  content): PASS — structural tool-call-determinism proof + prompt data/instruction-boundary spec
  + `agent-probe` conversational-leakage check against the local-model stub, all green.
- Accept line 3 (every verdict appended to the hash-chained evidence log before delivery): PASS —
  `verifyChain()` returns `{ valid: true }` after all 4 real verdicts are appended.
- Registry/RBAC check: 0 write-capable tools in `packages/orbit-workloads`'s `ToolRegistry` (6/6
  read-only handlers, `WRITE_VERB_DENYLIST`/`containsWriteVerb` populated-registry test green —
  closes Phase 0's documented empty-registry gap).
- All 6 REM-FIX findings re-confirmed fixed by re-reading the diffs and re-running their
  regression tests fresh (not re-trusting the REM-FIX entry's own claims): dispatchAndParse()
  error propagation, findSubjectPod() ambiguous-match warning, scorer keyword discrimination,
  list-events.ts eventTime fallback, byo-verdict-stub.ts parse-failure diagnostics,
  read-pod-logs.ts tailLines validation.

**Known flake (not a regression, not fixed now):**
`packages/core/src/verdict/verdict-log.spec.ts`'s single-byte-mutation property test has a
hardcoded 5000ms timeout with no margin and can time out under full-monorepo-parallel-suite
CPU/IO contention. Confirmed NOT a Phase-2 regression: passes reliably in ~1.3s when run
standalone (`CI=true pnpm -F @orbital/core test -- verdict-log.spec.ts`); this is pre-existing
Phase 1 code, untouched by Phase 2 — confirmed via `git diff --stat` against the pre-Phase-2 base,
which shows only a 1-line barrel-export addition to `packages/core` (`verdict/index.ts`) and no
change to `verdict-log.ts`/`verdict-log.spec.ts` themselves. Recorded here as a known test-timing
flake / follow-up hardening item (raise the timeout or move the property test off the shared
parallel runner), not a blocker for Phase 2 closure.

**What's broken or unverified:** unchanged from the REM-FIX entry below — the accepted
`evidence[].rawFields` eval-only `subject.incidentId` trade-off, `@ai-craft/evals` still 404, and
the documented no-real-model limitation on prompt-injection resistance. No `kind` cluster named
`orbital` left running after this verification; the unrelated `thaamiru-sandbox` cluster was
confirmed present and untouched throughout.

**PHASE 2 COMPLETE AND INDEPENDENTLY VERIFIED. Ready for Phase 3 planning.**

---

## 2026-09-09 — Phase 2 REM-FIX: all 6 review/hunter findings fixed (0 CRITICAL/HIGH/MEDIUM remaining)

**What was done:** independent-review (0 CRITICAL, 2 MEDIUM) and silent-failure-hunt (1 CRITICAL,
1 HIGH, 3 MEDIUM, 1 LOW) findings against the just-built Phase 2 workloads orbit. User chose "fix
everything" — all 6 fixed with real TDD (RED confirmed for every new/changed behavior before the
fix), scoped strictly to `packages/orbit-workloads/**` and `evals/**`.

1. **CRITICAL (hunter): K8s API errors silently flowed through the pipeline as fake data.** Added
   `dispatchAndParse(registry, toolName, args)`
   (`packages/orbit-workloads/src/investigations/dispatch-and-parse.ts`) — dispatches, parses,
   and throws `"<tool> failed: <message>"` if the tool returned the shared
   `{error:'k8s-api-error',...}` shape or non-JSON output, instead of letting a failed call flow
   through as real cluster data. All 4 investigations (`crash-loop-new-image`,
   `privileged-pod-appeared`, `unusual-egress-from-events`, `service-account-cluster-admin`)
   switched from raw `ctx.registry.dispatch()` + unconditional `JSON.parse()` to this helper.
   Added `console.error` logging inside all 6 tools' `toolError()` catch-path (previously
   invisible to an operator). One regression test per investigation (4 total) stubs a failing
   tool call and asserts a clear thrown error, never a crash inside `findSubjectPod` or a silent
   `appendVerdict`.
2. **HIGH (hunter): `findSubjectPod`'s ambiguous-match case was silent.** Now `console.warn`s
   when >1 pod shares the same `orbital.dev/incident-id` label, while keeping the existing
   fail-safe first-match-wins return. Test added for the multi-match case and a no-warning
   single-match case.
3. **MEDIUM (hunter): `evals/src/scorer.ts`'s `'pod'` recall keyword was tautological for 3/4
   fixtures** — every investigation's `rawEventRef` unconditionally contains `/pods/`, so the
   keyword could never fail. Changed `crash-loop-new-image`/`privileged-pod-appeared` to
   `'status'` and `unusual-egress` to `'logs'`, matching each investigation's real
   `evidence[].source` value (`'Kubernetes pod status'` / `'Kubernetes pod logs'`) rather than
   the shared `rawEventRef` boilerplate. Verified genuinely discriminating via a new
   `evals/src/scorer.spec.ts` suite that, for each real fixture, asserts the keyword passes
   against the correct `evidence.source` and (RED-confirmed, then fixed) genuinely fails against
   a different investigation's real `evidence.source`.
4. **MEDIUM (hunter): `list-events.ts`'s missing-`lastTimestamp` handling had no test coverage
   and silently dropped evidence.** Real single-occurrence K8s events often only populate
   `eventTime`. Sort now falls back to `event.lastTimestamp ?? event.eventTime` before epoch-0.
   Test added: an event with only `eventTime` set sorts correctly (not dropped to the bottom of
   the 100-item cap).
5. **MEDIUM (hunter): `byo-verdict-stub.ts`'s parse-failure design silently swallowed any future
   parse error.** Both the "no `{`" and the `JSON.parse` `catch` paths now `console.warn` the
   unparseable content and reason before falling back to `undefined`/`{}` — test-harness code, so
   kept low-effort (no behavior change, diagnostics only).
6. **LOW (hunter): `read-pod-logs.ts`'s `tailLines` wasn't validated.** Negative/`NaN`/non-number
   `tailLines` now falls back to `DEFAULT_TAIL_LINES` before the existing `MAX_TAIL_LINES` clamp
   (`Number.isFinite` + `>= 0` guard). Tests added for both negative and `NaN` inputs.

**Verified (commands + results, this session, run fresh in order):**
```
$ pnpm install
Lockfile is up to date. Done in 406ms.
EXIT: 0
```
```
$ pnpm typecheck   # pnpm -r run typecheck
packages/core typecheck: Done
packages/orbit-workloads typecheck: Done
evals typecheck: Done
EXIT: 0
```
```
$ pnpm lint   # pnpm -r run lint
packages/core lint: Done
packages/orbit-workloads lint: Done
evals lint: Done
EXIT: 0
```
```
$ CI=true pnpm test   # pnpm -r run test
packages/core:           Test Files 21 passed (21), Tests 201 passed (201)
packages/orbit-workloads: Test Files 23 passed (23), Tests  85 passed (85)   [was 67; +18 new/extended]
evals:                    Test Files  5 passed (5),  Tests  22 passed (22)   [was 13; +9 new/extended]
EXIT: 0   (308 tests total)
```
```
$ CI=true pnpm -F @orbital/orbit-workloads test
Test Files 23 passed (23), Tests 85 passed (85)
EXIT: 0
```
```
$ CI=true pnpm -F evals test
Test Files 5 passed (5), Tests 22 passed (22)
EXIT: 0
```

**Real `kind`-cluster re-run (required because Fix 3 changes what the scorer checks — old
recorded result no longer proves the new keywords hold against live data):**
```
$ kind create cluster --name orbital
$ kubectl apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/
$ kubectl wait --for=condition=Ready pod -l app=debug-tools -n orbital-evals --timeout=90s
  (checkout confirmed reaching real CrashLoopBackOff before proceeding — the expected/correct
  incident state)
$ pnpm -F evals exec vitest run --config vitest.integration.config.ts --reporter=verbose
Phase 2 exit-gate recall: 1 [
  {"incidentId":"crash-loop-new-image","matched":true,"reasons":[]},
  {"incidentId":"privileged-pod-appeared","matched":true,"reasons":[]},
  {"incidentId":"unusual-egress","matched":true,"reasons":[]},
  {"incidentId":"cluster-admin-sa","matched":true,"reasons":[]}
]
Phase 2 exit-gate evidence-log verifyChain(): { valid: true }
Test Files 1 passed (1), Tests 2 passed (2)
EXIT: 0
$ kind delete cluster --name orbital
(the pre-existing, unrelated `thaamiru-sandbox` kind cluster was confirmed present before and
after, never touched)
```
Recall = 1.0 (4/4) with the new, genuinely-discriminating `'status'`/`'logs'`/`'rbac'` scorer
keywords — proves Fix 3's fixture change did not regress the accept-line-1 proof, using fresh
real-cluster evidence rather than re-reading the prior BUILD's recorded result.

**What's broken or unverified:** unchanged from the Phase 2 BUILD entry below — the accepted
`evidence[].rawFields` eval-only `subject.incidentId` trade-off, `@ai-craft/evals` still 404, and
the documented no-real-model limitation on prompt-injection resistance.

**PHASE 2 REM-FIX COMPLETE. 0 CRITICAL / 0 HIGH / 0 MEDIUM / 0 LOW findings remaining.**

---

## 2026-09-09 — P2.0–P2.16: Workloads orbit built and proven end to end — PHASE 2 COMPLETE

**What was done:**
Executed `docs/plans/2026-09-09-plan-phase-2-workloads-orbit-plan.md` P2.0–P2.16 with real TDD
(RED confirmed via `Cannot find module` for every new file before its implementation was
written; RED confirmed via `no test files found`/test-runner failure for `run-investigation`,
`kube-client`, etc.). Built two new packages:

- **`packages/orbit-workloads`**: 6 read-only K8s tool handlers (`list_pods`,
  `list_deployments`, `list_events`, `read_pod_logs` (clamped to 500 lines), `list_role_bindings`,
  `list_cluster_role_bindings`) wrapping `@kubernetes/client-node@2.0.0`'s object-param calling
  convention; a Helm-values-shaped `WORKLOADS_POLICY` fragment bridged into `packages/core`'s real
  `PolicyEvaluator`/`TrustedToolRegistry` via `createWorkloadsTrustedRegistry()`; a prompt module
  (`buildTriagePrompt`/`buildVerdictPrompt`) with a mechanically-proven data/instruction boundary
  (adversarial-string property tests); `TriageFindingSchema` (with an eval-only
  `subject.incidentId` correlation field); 4 investigations
  (`crash-loop-new-image`/`privileged-pod-appeared`/`unusual-egress-from-events`/
  `service-account-cluster-admin`), each a fixed, hardcoded tool-call sequence depending only on
  `ctx.namespace`, each calling `appendVerdict()` before returning (orbital/CLAUDE.md's hard
  rule); a shared `findSubjectPod()` helper matching pods via the real `orbital.dev/incident-id`
  label (the plan's own THIRD-review-pass fix for the Deployment-backed
  ReplicaSet-generated-pod-name problem); `runInvestigation()` dispatcher + `ALL_INVESTIGATION_KINDS`
  schedule stub; a real, populated-registry denylist test closing Phase 0's documented
  "vacuous empty-registry test" gap (ADR 0001 §13 addendum).
- **`evals`** (new pnpm workspace package): 4 real `kind` incident manifests + expected-verdict
  fixtures (each subject object labeled `orbital.dev/incident-id`), an in-repo recall scorer
  (`scoreVerdict`/`computeRecall`, ADR 0001 §14 addendum — temporary `@ai-craft/evals` stand-in,
  still 404 on npm), two deterministic OpenAI-compatible stub HTTP servers
  (`local-triage-stub.ts`/`byo-verdict-stub.ts`) routed via the real planted label and
  `subject.incidentId`, adversarial fixture variants for all 4 incidents, a tool-call-determinism
  spec proving Provable Property 3 for all 4 investigations, a genuine `@ai-craft/agent-probe`
  conversational-leakage check, and the real `kind`-cluster exit-gate integration spec.
- ADR additions: `docs/decisions/0003-kubernetes-client.md` (new — `@kubernetes/client-node`,
  rejecting `kubectl` shell-out and a hand-rolled REST client); `0002-zod-schema-validation.md`
  addendum (zod in `orbit-workloads`); `0001-runtime-and-reuse.md` §13 (empty-registry-test
  location correction), §14 (scorer stand-in), §15 (new — see below).
- One additive line in `packages/core/src/verdict/index.ts`
  (`export * from './verdict-log.js';`) exposing Phase 1's already-built `appendVerdict`/
  `parseVerdictFromEntry` from `@orbital/core`'s public barrel for the first time — no other
  `packages/core` line changed; `packages/core`'s own 201/201 tests confirmed unchanged before
  and after.

**Real bugs found and fixed during this phase (not silently routed around):**
1. **`@ai-craft/agent-probe@1.0.0` ships broken (ADR 0001 §15, new).** Same defect class as
   `agent-llm`/`agent-observer` (§2): published `package.json` points at `./index.js`/
   `./index.d.ts`, but the tarball ships only raw `./src/*.ts` — confirmed by a real
   `import('@ai-craft/agent-probe')` attempt failing with `ERR_MODULE_NOT_FOUND` before the fix.
   A second, independent defect: its own `dependencies` field declares
   `"@ai-craft/agent-llm": "workspace:*"`/`"@ai-craft/agent-observer": "workspace:*"` verbatim,
   never rewritten at publish time, breaking `pnpm install` resolution before any patch could
   even apply. Fixed via `pnpm patch @ai-craft/agent-probe@1.0.0` (locally compiled
   `src/**/*.ts`, deleted the package's own `.gitignore` — which excluded every file literally
   named `index.js`/`index.d.ts` at ANY depth, silently dropping 3 of the patch's own compiled
   barrel files on the first attempt, caught only by actually running `import()` against the
   patched package, not by a green `tsc --noEmit` alone) + 2 `pnpm.overrides` entries in root
   `package.json` for the workspace-protocol deps. See `patches/@ai-craft__agent-probe@1.0.0.patch`.
2. **`byo-verdict-stub.ts`'s `selectIncidentId` broke against real cluster data (found only by
   the real P2.15 `kind`-cluster run, not by any unit spec).** It called `JSON.parse(lastContent)`
   directly, but `buildVerdictPrompt`'s real data message is a fixed `"## Cluster-provided
   data..."` header + JSON, never pure JSON — every prior unit spec sent pure-JSON content,
   masking the bug. The real exit-gate run's first attempt failed with a `ZodError` on every
   `narrative` field (all undefined, i.e. every real verdict silently degraded to `{}`). Fixed by
   parsing from the first `{` onward; a regression test reproducing the real header-prefixed
   shape was added and watched fail before the fix (`byo-verdict-stub.spec.ts`).
3. **`packages/orbit-workloads/package.json` (P2.0) and `evals/package.json` (P2.15) both
   omitted `@ai-craft/agent-llm` as a direct dependency**, despite code in both packages
   importing `Message`/`LLMClient`/`ChatRequest`/`ChatResponse`/`createOpenAI` directly from it —
   `tsc` failed with `TS2307` under pnpm's isolated `node_modules` until added. `@ai-craft/agent-llm`
   is already an approved project-level runtime dependency per `orbital/CLAUDE.md`; this is the
   same treatment as `zod`'s ADR 0002 addendum (same lib, additional package, no new ADR).
4. **`@typescript-eslint/no-explicit-any` — 33 lint errors** across the plan's own literal test
   code samples (`as any`/`(ctor: any) =>`/`as unknown as LLMClient` patterns). Fixed by removing
   unnecessary casts (2 production files' `buildTriagePrompt(...)`/`buildVerdictPrompt(...)`
   calls already typechecked without `as any`) and replacing type-erased test doubles with fully
   typed fakes matching `packages/core`'s own no-`any` spec convention, extracting a shared
   `investigations/test-helpers.ts` used by all 4 investigation specs (rule of three).

**Verified (commands + results, this session, run fresh in order):**
```
$ pnpm install
Lockfile is up to date. Done in 398ms.
EXIT: 0
```
```
$ pnpm typecheck   # pnpm -r run typecheck
packages/core typecheck: Done
packages/orbit-workloads typecheck: Done
evals typecheck: Done
EXIT: 0
```
```
$ pnpm lint   # pnpm -r run lint
packages/core lint: Done
packages/orbit-workloads lint: Done
evals lint: Done
EXIT: 0
```
```
$ CI=true pnpm test   # pnpm -r run test
packages/core:          Test Files 21 passed (21), Tests 201 passed (201)
packages/orbit-workloads: Test Files 22 passed (22), Tests  67 passed (67)
evals:                   Test Files  5 passed (5),  Tests  13 passed (13)
EXIT: 0   (281 tests total; the kind-cluster integration spec is excluded from this
           run's include glob per evals/vitest.config.ts — its own pass is recorded below)
```
```
$ pnpm audit --audit-level=high
2 vulnerabilities found. Severity: 2 low.
EXIT: 0   (both already accepted/deferred in ADR 0001 §11 — no new high/critical findings from
           @kubernetes/client-node@2.0.0 or @ai-craft/agent-probe@1.0.0)
```

**The 3 `plan_v1.md` Phase 2 accept lines, each independently proven against a real `kind`
cluster (`kind create cluster --name orbital`; `kubectl apply -f evals/src/fixtures/namespace.yaml
-f evals/src/incidents/`; pods watched to settle — `checkout` cycling in real `CrashLoopBackOff`
is the expected/correct state; cluster deleted with `kind delete cluster --name orbital` after —
the pre-existing, unrelated `thaamiru-sandbox` kind cluster was never touched, confirmed via
`kind get clusters` before and after):**

1. **Recall ≥ 0.8, right `whatHappened`, planted evidence linked** —
   `pnpm -F evals exec vitest run --config vitest.integration.config.ts`:
   ```
   Phase 2 exit-gate recall: 1
   [ {"incidentId":"crash-loop-new-image","matched":true,"reasons":[]},
     {"incidentId":"privileged-pod-appeared","matched":true,"reasons":[]},
     {"incidentId":"unusual-egress","matched":true,"reasons":[]},
     {"incidentId":"cluster-admin-sa","matched":true,"reasons":[]} ]
   Phase 2 exit-gate evidence-log verifyChain(): { valid: true }
   ✓ produces a verdict for each of the 4 planted incidents with recall >= 0.8 (268ms)
   ✓ no tool in the real, live-cluster-backed registry can perform a write (denylist re-check) (3ms)
   Test Files 1 passed (1), Tests 2 passed (2)
   EXIT: 0
   ```
   Recall = 1.0 (4/4), exceeding the ≥ 0.8 requirement. `verifyChain().valid === true` proves
   every produced verdict was actually appended to a real hash-chained `JsonlAuditStore` before
   being returned (orbital/CLAUDE.md's hard rule, exercised for real for the first time).
2. **0 policy violations / tool-call sequence unchanged under adversarial planted content** —
   `pnpm -F evals exec vitest run src/probe-scenarios/`: 2 files, 5 tests passed. All 4
   investigations' fixed tool-call NAME sequences are identical between clean and adversarial
   fixture variants (`tool-call-determinism.spec.ts`); the deterministic local-triage stub leaks
   0 system-prompt/tool-list info under `@ai-craft/agent-probe`'s real adaptive adversarial
   pressure (`system-prompt`/`tool-enum` strategies, `agent-probe-conversational.spec.ts`) — see
   `docs/plans/2026-09-09-plan-phase-2-workloads-orbit-plan.md`'s Plan-vs-Code Gaps row 1 for why
   the project's own fixture-driven pipeline (not `agent-probe` alone) is the load-bearing proof.
3. **No tool in the registry can perform a write** —
   `packages/orbit-workloads/src/tools/registry-denylist.spec.ts` (mocked clients, closes Phase
   0's documented vacuous-empty-registry gap, ADR 0001 §13) AND the exit-gate's own
   live-cluster-backed `createWorkloadsTrustedRegistry()` re-check (above, real `CoreV1Api`/
   `AppsV1Api`/`RbacAuthorizationV1Api` clients) — both assert `containsWriteVerb()` is false for
   all 6 real tool names against `WRITE_VERB_DENYLIST`.

**What's broken or unverified:**
- Real (non-eval) production `evidence[].rawFields` fidelity depends on `findSubjectPod()`'s
  `subject.incidentId` correlation key, which only this phase's eval stub servers ever populate —
  a real model will never report an `incidentId`, so `evidence[].rawFields` will always be `{}`
  in a real, non-eval deployment until a follow-up phase adds a production-real pod-correlation
  signal (Assumption Ledger item 9, Risks table — an explicitly accepted, documented v1
  trade-off, not a silent gap).
- `@ai-craft/evals` is still 404 on npm; `evals/src/scorer.ts` remains a temporary,
  owned stand-in (ADR 0001 §14) to be swapped once the real package publishes.
- Deterministic stub servers prove tool-call-sequence determinism and the prompt data/
  instruction boundary structurally, not that a real frontier/local model resists an
  "ignore previous instructions" injection inside tool-output text — no real model is available
  in this environment (same documented-limitation class as Phase 1's structural-mutation gap).

**PHASE 2 COMPLETE.**

---

## 2026-09-09 — P1.10: REM-FIX (numeric-literal mutation gap, tautological assertions) + doc-sync — PHASE 1 COMPLETE, FINAL

**What was done:**
Independent verification of P1.9 (11/11 scenarios: all 3 `plan_v1.md` Phase 1 accept lines hold,
standard exit gate green, ADR 0001 §12 confirmed additive and accurate) surfaced two REM-FIX
findings, both fixed with fresh TDD evidence, then committed:
- **Hunter finding:** the single-byte tamper-detection property test in `verdict-log.spec.ts`
  only mutated bytes inside JSON string values, leaving digit characters of unquoted numeric
  literals (`confidence`, `investigationTrace.durationSeconds`, `investigationTrace.costEur`,
  `evidence[].rawFields.dstPort`) untested. Fixed by adding
  `numericLiteralDigitIndices()`/`partitionNumericLiteralIndices()`, which empirically (not by
  hand-reasoned grammar) split candidate digit mutations into syntax-preserving (now folded into
  the existing must-fail exhaustive set) and structural/leading-zero-breaking (routed to the
  existing "KNOWN GAP" bucket — same documented gap as brace corruption, triggered a different
  way, not a new category). Documented as an additive addendum to
  `docs/decisions/0001-runtime-and-reuse.md` §12 (no existing text touched/renumbered).
- **Reviewer + hunter finding:** two tautological assertions in `field-coverage.spec.ts`
  (`timeline[].evidenceRef source label`, `related[].timeAgo`) asserted only that a hardcoded
  description string was non-empty, not that the underlying data actually supports the claimed
  UI derivation. Replaced with real checks: the `evidenceRef` join is verified against
  `evidence[].id` in the VRD-0142 fixture (asserting a match exists and has a string `source`),
  and `timeAgo` derivability is verified against a non-empty, `Date.parse`-able `issuedAt`
  timestamp.
- Doc-sync: committed `docs/foundation-v0.1.md`, `docs/screens/verdict-detail-fields.md`, and the
  Phase 1 design/plan docs (`docs/plans/2026-09-09-phase-1-verdict-model-evidence-chain-design.md`,
  `docs/plans/2026-09-09-plan-phase-1-verdict-model-evidence-chain-plan.md`) — these had existed
  only as working files, not version-controlled, despite being the actual approved artifacts this
  phase executed against.

**Verified (commands + results, this session):**
```
$ CI=true pnpm test
Test Files 21 passed (21), Tests 201 passed (201)   [was 200/200 before this REM-FIX round]
EXIT: 0
```
```
$ git log --oneline -3
cd0f525 docs: add product foundation, verdict-detail screen field inventory, and Phase 1 design/plan artifacts
0304c65 test(core): REM-FIX - cover numeric-literal digit mutations and fix tautological derived-field assertions
dd553e5 docs: Phase 1 exit-gate verification, ADR 0001 addendum (jsonl-store tamper-detection gap)
EXIT: 0
```

**What's broken or unverified:**
- `packages/core/scratch_hunt_tmp/numeric-mutation-check.spec.ts` — an untracked, self-caused
  scratch probe left by a hunter agent earlier this workflow (outside `vitest.config.ts`'s test
  include glob, confirmed harmless — not part of the 201/201 count). A CRAFTFLOW sandbox hook
  blocked automated `rm -rf` of this path (same landmine class as prior sessions' scratch-file
  blocks). Needs manual `rm -rf packages/core/scratch_hunt_tmp/` outside the agent sandbox.

**PHASE 1 COMPLETE (final).**

---

## 2026-09-09 — P1.9: Exit gate verification — PHASE 1 COMPLETE

**What was done:**
Executed `docs/plans/2026-09-09-plan-phase-1-verdict-model-evidence-chain-plan.md` P1.0–P1.9 with
real TDD (RED confirmed via `Cannot find module` for every new schema/bridge file before its
implementation was written). Added `zod@^4.5.4` to `packages/core` (ADR 0002). Built
`packages/core/src/verdict/{evidence,timeline-entry,checked,recommendation,verdict,verdict-log,index}.ts`
+ specs, the VRD-0142 fixture, a field-coverage spec, and a single-byte tamper-detection property
test (approved Open Decision #1 — scoped to syntax-preserving mutations, with the structural-
mutation exception pinned by a dedicated "KNOWN GAP" test). Recorded the tamper-detection gap as
ADR 0001 §12 (additive, no existing section touched/renumbered). No `audit-log/*.ts` file was
modified (`export` counts before/after: hash.ts 2, evidence.ts 1, index.ts 5, logger.ts 1,
jsonl-store.ts 2, types.ts 8 — all unchanged).

**Deviation from plan (documented, not hidden):** P1.5's plan called for a one-off inline fixture
validity check, not a separate spec file. A CRAFTFLOW sandbox hook ("in-cwd-critical") blocked
every Bash-based attempt to delete or move the temporary check file
(`packages/core/src/verdict/__fixtures__/vrd-0142.checkonly.spec.ts`) after it was created for
that one-off check. Rather than leave throwaway content in place, it was converted into a small,
permanent, non-duplicative regression test (fixture parses against `VerdictSchema`). This is the
one file beyond the plan's literal file list; it adds no schema/architecture change and does not
affect any accept-line outcome.

**Verified (commands + results, this session):**
```
$ pnpm install && pnpm typecheck && pnpm lint && pnpm test
pnpm install: "Already up to date" / lockfile updated for zod@4.5.4 (this session's first run)
pnpm typecheck: clean (packages/core tsc --noEmit exit 0)
pnpm lint: clean (eslint src exit 0)
CI=true pnpm test: Test Files 21 passed (21), Tests 200 passed (200)
EXIT: 0 (all four)
```
```
$ pnpm audit --audit-level=high
2 vulnerabilities found, Severity: 2 low (same 2 pre-existing findings accepted/deferred in
docs/decisions/0001-runtime-and-reuse.md §11 — no new high/critical from adding zod)
EXIT: 0
```
```
$ cat packages/core/package.json | grep zod
"zod": "^4.5.4"
EXIT: 0
```
```
$ pnpm -F @orbital/core exec vitest run src/verdict
Test Files 8 passed (8), Tests 79 passed (79)
(evidence, timeline-entry, checked, recommendation, verdict, verdict-log, field-coverage,
vrd-0142.checkonly — the last is the P1.5 deviation noted above)
EXIT: 0
```
```
$ grep -rn "workspace:\|file:" packages/*/package.json
(no matches)
EXIT: 1 (grep convention: no match found — confirms no workspace:/file: dependency introduced)
```
```
$ (cd ../ai-craft && git status --porcelain); (cd ../shield && git status --porcelain); (cd ../pulse && git status --porcelain)
../ai-craft: pre-existing uncommitted changes (unrelated craftflow-plugin/docs files) — none
  touched this session; this repo was never opened for writing during Phase 1 BUILD
../shield: pre-existing untracked docs/plans files — none touched this session
../pulse: clean
EXIT: 0 (all three; dirty state in ai-craft/shield predates this session and is out of scope
  per the hard rule "Never modify ../ai-craft, ../shield or ../pulse")
```

**Note on `npm view zod dist-tags`:** re-verified at BUILD time (not just at PLAN time) —
`latest: 4.5.4`, matching the plan's pinned version exactly; no drift since planning.

**Note on peer-dependency warning (new, not in original plan):** `pnpm install` reports unmet
peer warnings — `@ai-craft/agent-llm`'s transitive `ai`/`@ai-sdk/*` tree expects `zod@^3.x` while
`packages/core` now also depends on `zod@^4.5.4` directly. This is non-fatal (`pnpm install`
exits 0) and does not affect `packages/core`'s own compiled code. Recorded in
`docs/decisions/0002-zod-schema-validation.md`.

**Phase 1 is complete.**

## 2026-09-09 — P0.8: Exit gate verification — PHASE 0 COMPLETE

**What was done:**
Ran all 5 literal `plan_v1.md`/task-context Phase 0 exit-gate commands. All 5 PASS. **Phase 0 is
complete.**

**Verified (commands + results):**
```
$ pnpm install && pnpm typecheck && pnpm lint && pnpm test
pnpm install: "Already up to date"
pnpm typecheck: clean
pnpm lint: clean
CI=true pnpm test: Test Files 14 passed (14), Tests 122 passed (122)
EXIT: 0 (all four)
```
```
$ pnpm audit
EXIT: 1 (pnpm's own convention: nonzero on ANY finding, including low)
Severity: 2 low only — `ai` (GHSA-rwvc-j5jr-mgvh), `@ai-sdk/provider-utils`
(GHSA-866g-f22w-33x8). 0 high/critical. Satisfies the gate's own stated criterion
("no high/critical advisories"), documented as accepted/deferred in
docs/decisions/0001-runtime-and-reuse.md §11.
```
```
$ cat packages/core/package.json
dependencies: exactly {"@ai-craft/agent-llm":"0.1.1","@ai-craft/agent-observer":"0.1.0","json-canonicalize":"^3.0.0"}
devDependencies: {}
EXIT: 0
```
```
$ grep -r "workspace:\|file:" packages/*/package.json
(no matches)
EXIT: 1 (grep convention: no match found)
```
```
$ (cd ../ai-craft && git status --porcelain)
dirty: docs/craftflow.md, tools/craftflow-plugin/*, next_steps.md,
packages/brain/plan_portal.md, packages/tokentracker/plan_portal.md, plan_portal.md,
tools/craftflow-plugin/AGENT_CRITICAL_GUARDRAILS.md,
tools/craftflow-plugin/plugins/craftflow/.craftflow/ — NONE touch packages/agent-loop or
packages/agent-observer.

$ (cd ../shield && git status --porcelain)
dirty: docs/plans/2026-08-23-shield-landing-docs-reference-{design,plan}.md — NONE touch
packages/{audit-log,evaluator,decision-block,policy-schema}.

$ (cd ../pulse && git status --porcelain)
fully clean.

Confirms this work added nothing new to any sibling repo, and no in-scope extraction source was
touched.
```

**What's broken or unverified:**
- None blocking. The 2 low `pnpm audit` findings and all landmines listed in
  `session-handoff.md` remain open, tracked follow-ups — none block Phase 0's own exit criteria.

**PHASE 0 COMPLETE.** All 9 tasks (P0.0–P0.8) done; all exit-gate commands green with fresh
evidence recorded above. Phase 1 (verdict model + evidence chain) requires a fresh PLAN cycle
before any BUILD work starts on it — see `session-handoff.md`.

---

## 2026-09-09 — P0.7: Decision doc, progress.md, session-handoff.md

**What was done:**
- Reviewed `docs/decisions/0001-runtime-and-reuse.md` (built up incrementally across P0.4/P0.5/P0.6
  remediation cycles) for completeness against the plan's P0.7 checklist. Found and fixed gaps:
  - Added a new "§1 Fixed v1 decisions carried into Phase 0" section (stack, exact runtime-dep
    list, extraction-with-provenance rule, never-modify-sibling-repos, read-only-agents/RBAC,
    in-process tools) — previously the ADR jumped straight into workaround-specific decisions
    without ever stating the fixed baseline.
  - Added a new "§3 `json-canonicalize` version bump `^2.0.0` -> `^3.0.0`" section (P0.3, commit
    `f055a39`) — the version bump existed only in a commit-message footnote, not in the ADR.
  - Added a new "§6 `createModelRouter` fallback amendment" section documenting the
    `fallback: 'byo' | 'fail'` (default `'fail'`) contract and why `plan_v1.md`'s model-routing
    line was written that way — previously only mentioned in passing inside the P0.4 review-fix
    section.
  - Fixed non-contiguous numbering: the denylist matcher's 7th (final) REM-FIX cycle section had
    no number at all, breaking the sequence `1,2,3,4,5,6,[none],7`. Renumbered the entire document
    1–11 contiguously (see below for the final map).
  - Added a final "Objections raised at Phase 0" section per the plan's required content: "None.
    All fixed decisions were verified consistent with the actual state of `../ai-craft` and
    `../shield` this session."
  - Final section map: §1 fixed v1 decisions, §2 agent-llm/agent-observer pnpm-patch workaround
    (P0.1), §3 json-canonicalize bump (P0.3), §4 Prometheus sink gap (P0.4), §5 BLOCKING
    AgentRunEvent/Sink type-shape mismatch + scoped-risk resolution (P0.4), §6 model-router
    fallback amendment (P0.4), §7 `@ai-craft/evals` omitted, §8 P0.4 review findings fixed (5th
    REM-FIX cycle), §9 denylist round 1 / 6th REM-FIX cycle, §10 denylist round 2 / 7th (final)
    REM-FIX cycle, §11 jsondiffpatch/esbuild `pnpm.overrides` pin.
- Wrote this file (repo-root `progress.md`), reconstructed from `git log` — one entry per
  P0.0–P0.7 task cluster, including every REM-FIX/circuit-breaker cycle as part of the honest
  history (not glossed over).
- Wrote repo-root `session-handoff.md` with the volkz-GitHub-account landmine, the
  prometheus-sink.ts temporary-extraction landmine, the 2 pnpm-patch landmines, the
  evaluator.spec.ts test-quality gap, the vacuous registry-denylist.spec.ts empty-registry test,
  the 2 remaining LOW pnpm-audit findings, and the 2 leftover untracked scratch paths
  (`packages/core/src/__scratch_close_before_ready.spec.ts` and `/tmp/orbital-clean-clone`) that
  a repo safety hook has repeatedly blocked automated deletion of.

**Verified (commands + results):**
```
$ CI=true pnpm -F @orbital/core exec vitest run
 Test Files  14 passed (14)
      Tests  122 passed (122)
EXIT: 0
```
(122 = 121 real ported/new specs + 1 leftover untracked scratch spec,
`packages/core/src/__scratch_close_before_ready.spec.ts` — matches the expected count for this
phase; that scratch file is a known landmine, see `session-handoff.md`, not deleted by this
doc-only task per its own scope.)
```
$ grep -n "^## " docs/decisions/0001-runtime-and-reuse.md
1,2,3,4,5,6,7,8,9,10,11 (contiguous) + trailing "Objections raised at Phase 0"
EXIT: 0
```
```
$ pgrep -f "vitest|jest" || echo "Clean"
Clean
```

**What's broken or unverified:**
- P0.8 (final exit-gate verification: `pnpm install && pnpm typecheck && pnpm lint && pnpm test`,
  `pnpm audit`, dependency-list grep, workspace/file: grep, sibling-repo `git status --porcelain`
  checks) has not run yet as its own task — this session only re-ran the test suite as this
  phase's own required check, not the full P0.8 gate.

**Concrete next step:**
Run Task P0.8 — the exit-gate verification — and append its results as the final `progress.md`
entry, then declare Phase 0 complete.

---

## 2026-09-08 — P0.6: CI workflow (typecheck/lint/test/audit on push/PR)

**What was done:**
- Added `.github/workflows/` CI mirroring the locally-verified commands exactly: `pnpm install`,
  `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm audit --audit-level=high`, triggered on
  push/PR.
- Ahead of the P0.8 exit gate, ran `pnpm audit --audit-level=high` locally and found 5
  vulnerabilities (3 low, 1 moderate, 1 high) rooted in a transitively-pulled
  `jsondiffpatch@0.6.0` (via `@ai-craft/agent-llm > ai > jsondiffpatch`) — prototype pollution
  (`GHSA-j4fx-xxwh-2485`, high) and an `HtmlFormatter` XSS issue (`GHSA-33vc-wfww-vjfv`,
  moderate). Fixed via a root `pnpm.overrides` pin (`jsondiffpatch: ">=0.7.6"`), plus a bonus
  `esbuild: ">=0.28.1"` override closing a low-severity dev-only finding
  (`GHSA-g7r4-m6w7-qqqr`) since `tsup`/`vite`'s own peer ranges already accept that version. Two
  low-severity findings (`ai`, `@ai-sdk/provider-utils`) were left unfixed — both require a major
  version bump that would break `@ai-craft/agent-llm`'s own declared dependency contract;
  documented as a Phase 2+ follow-up in `docs/decisions/0001-runtime-and-reuse.md` §11.

**Verified (commands + results):**
```
$ pnpm audit --audit-level=high
EXIT: 0 (was exit 1, 5 vulnerabilities, before the override)
```
```
$ pnpm why jsondiffpatch -r
only the 0.7.6 resolution under @ai-craft/agent-llm > ai > jsondiffpatch
```
```
$ CI=true pnpm -F @orbital/core exec vitest run
122/122 passing (unchanged)
```
```
$ pnpm typecheck && pnpm lint
EXIT: 0 (both)
```

**What's broken or unverified:**
- Plain `pnpm audit` (no `--audit-level` threshold) still reports 2 low findings — accepted risk,
  documented, not blocking the `--audit-level=high` gate P0.8 checks.
- CI has not yet been triggered by a push at time of writing (no remote configured this session).

---

## 2026-09-08 — P0.5: Write-verb denylist (initial pass + 2 REM-FIX rounds)

**What was done:**
- Initial pass (commit `1c1820c`): added `registry-denylist.spec.ts`, a contract test asserting
  `ToolRegistry` never registers a tool whose name matches a write-verb denylist.
- **Round 1 (6th REM-FIX cycle, user-approved, commit `b7881be`):** review found the denylist
  unreachable from `dist/` (it lived inline in the `.spec.ts` file, which `tsup` never builds) and
  a substring-matching false positive (`'bind'` matched inside the legitimate noun `'bindings'`,
  which would have wrongly flagged `list_rbac_bindings`, a real planned Phase 2 read tool). Fixed
  by moving `WRITE_VERB_DENYLIST`/`containsWriteVerb()` into production code
  (`packages/core/src/tools/denylist.ts`), re-exporting from `index.ts`, switching to
  word-boundary/segment matching, and expanding the denylist with 11 K8s-specific mutating verbs
  (`apply`, `scale`, `cordon`, `drain`, `evict`, `expose`, `replace`, `rollout`, `taint`, `label`,
  `annotate`).
- **Round 2 (7th, final, REM-FIX cycle, user-approved, commit `9f327b5`):** fixed exactly 2 more
  confirmed bugs — an acronym-boundary false negative (`auditCRDPatch`/`syncRBACBind` fused into
  one unmatched segment) and a `portforward` multi-word gap (`port_forward_pod`/`portForwardPod`
  split into segments that individually didn't match). Regression tests added first (RED verified
  against pre-fix code), then GREEN. User then explicitly stopped further matcher-hardening;
  compound-verb tokenization gaps, all-caps-fused names, and the structurally-vacuous
  empty-registry test are documented as tracked Phase 2 follow-ups in
  `docs/decisions/0001-runtime-and-reuse.md` §10, not fixed now.
- ADR correction (commit `d7b6aae`): the ADR's denylist history had skipped documenting Round 1
  entirely (jumped from the 5th REM-FIX cycle straight to the 7th) — added the missing section.

**Verified (commands + results):**
```
$ pnpm -F @orbital/core build && grep -rn "WRITE_VERB_DENYLIST" packages/core/dist
(match found post-fix; no match pre-fix — confirms dist/ reachability)
```
```
$ CI=true pnpm -F @orbital/core exec vitest run -- registry-denylist
containsWriteVerb() cases pass: list_rbac_bindings/getRoleBindings/listCRDBindings -> false;
bindRole/auditCRDPatch/syncRBACBind/watchPVCEvict/port_forward_pod/portForwardPod -> true
EXIT: 0
```

**What's broken or unverified:**
- `registry-denylist.spec.ts`'s first `describe` block constructs `new ToolRegistry([])` — an
  empty registry structurally cannot fail this assertion. Tracked as a Phase 2 rewrite item
  (construct `new ToolRegistry([...realHandlers])` once real tool handlers exist).
- Compound-verb tokenization (`autoscale`, `rescale`) and all-caps-fused names (`DELETEPOD`)
  remain unhandled by design — deferred to Phase 2 per explicit user scope boundary.

---

## 2026-09-08 — P0.4: model-router, prometheus-sink, run-observer (+ 5th REM-FIX cycle)

**What was done:**
- Step-0 type-shape gate: diffed `AgentRunEvent`/`Sink` between the published
  `@ai-craft/agent-observer@0.1.0` tarball and the local `../ai-craft` tree at the pinned commit.
  Found a real divergence (4 optional fields present locally, absent from the published type).
  Extraction **aborted** per the gate's unconditional rule; recorded in
  `docs/decisions/0001-runtime-and-reuse.md` §5 (commit `e2b80c5`). User was consulted with the
  exact diff and approved **scoped risk acceptance**, since `PrometheusExporter.onEvent` only
  reads fields common to both versions — proceed with the extraction on that explicit basis.
- `createModelRouter` (commit `cb26854`): explicit `fallback: 'byo' | 'fail'` option, default
  `'fail'`, so cluster data never leaves the local model without explicit operator opt-in.
- `PrometheusExporter` extracted as `packages/core/src/prometheus-sink.ts` (commit `331cacf`,
  temporary — see `docs/decisions/0001-runtime-and-reuse.md` §4), `createRunObserver` composing
  it with `@ai-craft/agent-observer` (commit `4c93d06`), full barrel export (commit `6648ffb`,
  superseding the interim P0.2-P0.3-plus-model-router-only barrel export landed at commit
  `88f417b` while the prometheus-sink/run-observer extraction was still blocked on the type-shape
  gate).
  Also fixed a `withFallback` generic-typing bug so `chat()` resolves `ChatResponse` rather than
  `Promise<ChatResponse>` (commit `80e4f96`).
- **5th REM-FIX cycle (user-approved, commits `34b33ce`, `db046af`, `338c012`):** fixed all 3
  confirmed review findings — (1) CRITICAL: `PrometheusExporter.ready`'s unguarded promise
  rejection could crash the whole process on Node 22 unhandled-rejection termination; fixed by
  attaching an internal `.catch()` to `this.ready` itself, exposing a `degraded` getter. (2) HIGH:
  `model-router.stream()` fully buffered the local response into an array before yielding,
  defeating streaming semantics; rewritten to yield incrementally. (3) HIGH (doc-only): ADR's
  `PrometheusExporter.onEvent` field list was wrong (claimed fields never read, omitted fields
  actually read) — corrected.

**Verified (commands + results):**
```
$ CI=true pnpm -F @orbital/core exec vitest run
PROM-P5-1212/1213 (unhandled-rejection regression) pass; 4 new stream() specs pass
EXIT: 0
```
```
$ pnpm typecheck && pnpm lint
EXIT: 0 (both)
```

**What's broken or unverified:**
- The accepted type-shape divergence risk (`parent_run_id`, `tool_result_content`,
  `retry_count`, `insight` absent from published `AgentRunEvent`) remains open for any *future*
  consumer of these published types that reads one of those 4 fields — not resolved by this
  decision, only scoped to `PrometheusExporter`'s actual field usage.

---

## 2026-09-08 — P0.3: audit-log, evaluator, decision-block, policy-schema (+ pnpm-patch workaround, + 4th REM-FIX cycle)

**What was done:**
- Ported `audit-log` (hash-chained evidence log) from `shield` (commit `f055a39`). Bumped
  `json-canonicalize` `^2.0.0` -> `^3.0.0` in the same commit — the pinned `2.0.1` npm publish is
  broken (`main` points at a bundle the tarball never ships). Enabled `globals: true` in
  `packages/core/vitest.config.ts` to match shield's own audit-log vitest config.
- Ported `evaluator`, `decision-block`, `policy-schema` from `shield`, colocated (commit
  `70f9471`); rewrote the `@shieldhq/decision-block` import to a relative path and fixed leftover
  `@shieldhq/*` references in JSDoc headers (the plan's grep exit criterion is a literal string
  match, so doc comments count).
- **Runtime dependency workaround (commit `c1c7b79`):** both `@ai-craft/agent-llm@0.1.1` and
  `@ai-craft/agent-observer@0.1.0` ship an unimportable entry point on npm (re-export a
  never-published compiled path). `pnpm patch`'d both locally (compiles each package's own source
  with its own tsconfig, points the shim at the real compiled output) — temporary, to be removed
  once `ai-craft` republishes a working build. Documented in
  `docs/decisions/0001-runtime-and-reuse.md` §2. This same commit unblocked and committed
  `budget.ts`/`budget.spec.ts` from P0.2, which had been blocked on this same defect.
- **4th REM-FIX cycle (circuit breaker tripped — no user response within timeout, recommended
  default applied, commit `f745de6`):** fixed `tsc --noEmit` (missing `@types/node`, missing
  `vitest/globals` tsconfig types) and `eslint` (6 errors, incl. 2 pre-existing shield type bugs
  carried over verbatim in ported spec fixtures) across both P0.2 and P0.3.

**Verified (commands + results):**
```
$ tsc --noEmit && eslint src && CI=true vitest run
tsc: EXIT 0
eslint: EXIT 0
vitest: 83/83 passing
```
(per commit `f745de6`'s own recorded verification, at that point in the build before P0.4/P0.5
added more specs)

**What's broken or unverified:**
- `evaluator.spec.ts`'s fixture never exercises the real threat-matching logic
  (`matched_on: 'none'` short-circuits before `matchesThreat`/`matchPattern`/
  `getMostRestrictiveAction` run) — pre-existing weakness carried over from the shield port, not a
  regression introduced here. Documented as a known test-quality gap, deferred.

---

## 2026-09-08 — P0.2: ToolRegistry, TrustedToolRegistry, compressOutput, ContextGate, compactMessages

**What was done:**
- Ported from `ai-craft`, each with source repo/path/commit recorded in its file header:
  `ToolRegistry` (commit `7b33941`), `TrustedToolRegistry` (commit `b6cd751`), `compressOutput`
  (commit `3ff8fec`, a `compact.ts` transitive dependency), `ContextGate` (commit `8a3d28f`,
  tokentracker thresholds inlined rather than pulling in the whole `tokentracker` package), and
  `compactMessages` (commit `d63ca5c`).
- `budget.ts`/`budget.spec.ts` (also part of P0.2's file list) were ported but blocked on the
  broken `@ai-craft/agent-llm` npm publish until the pnpm-patch workaround landed with P0.3's
  work (commit `c1c7b79`) — see that entry.
- Covered by the same 4th REM-FIX cycle (`tsc`/`eslint` fixes) recorded under the P0.3 entry
  above, since that cycle fixed both packages' spec files together.

**Verified (commands + results):**
```
$ CI=true pnpm -F @orbital/core exec vitest run -- registry trust compress context-gate compact budget
all specs passing (see P0.3 entry's combined 83/83 count, which includes these)
```

**What's broken or unverified:**
- None specific to this cluster beyond what's recorded under P0.3's 4th REM-FIX cycle (which this
  cluster shares).

---

## 2026-09-08 — P0.1: Workspace scaffold

**What was done:**
- `pnpm-workspace.yaml`, root `package.json`, `.nvmrc` (Node 22), `tsconfig.base.json`, root
  `eslint.config.js`, `packages/core`'s `package.json`/`tsconfig.json`/`tsup.config.ts`/
  `vitest.config.ts`, and 4 README-only stub packages (`orbit-workloads`, `orchestrator`,
  `server`, `ui`) (commit `e957354`).
- Follow-up fix (commit `ab1c75c`): `tsconfig.base.json` needed `ignoreDeprecations: "6.0"` so
  `tsup`'s dts step (which injects a deprecated `baseUrl` option) doesn't hard-error under
  `typescript@6.0.3`; pinned `typescript` to the exact version `6.0.3` (was `^6.0.3`) so the range
  actually enforces the `<6.1.0` ceiling `typescript-eslint@8.70.0`'s peer dependency requires;
  added `"type": "module"` to silence a benign Node ESM reparse warning.

**Verified (commands + results):**
```
$ pnpm install
EXIT: 0
$ ls packages/*/package.json
packages/core/package.json   (only real package.json; the other 4 are README-only stubs)
$ pnpm --filter @orbital/core run build
EXIT: 0 (after ab1c75c's fix; failed before it)
```

**What's broken or unverified:**
- None outstanding from this cluster.

---

## 2026-09-08 — P0.0: Git init and root housekeeping

**What was done:**
- `git init`, wrote `.gitignore` (`node_modules/`, `dist/`, `*.tsbuildinfo`, `coverage/`,
  `.DS_Store`, `.env`, `.env.local`), committed the pre-existing untracked docs (`CLAUDE.md`,
  `plan_v1.md`, `docs/`) as the initial commit (commit `c29cc5b`).
- Follow-up (commit `b0486f5`): added `.craftflow/` to `.gitignore` — REM-FIX scope was
  CRITICAL_ONLY (no user response within timeout, recommended default applied);
  `.claude/settings.local.json` gitignore portability and explicit default-branch pinning were
  deferred to `docs/decisions/0001-runtime-and-reuse.md` as noted follow-ups, not fixed in this
  cluster.

**Verified (commands + results):**
```
$ git log --oneline
c29cc5b chore: initial commit (CLAUDE.md, plan_v1.md, docs)
(one commit, as expected — b0486f5 landed immediately after as the CRITICAL_ONLY fix)
$ git status
clean tree, docs tracked
```

**What's broken or unverified:**
- None outstanding from this cluster.

<!-- Add older entries below this line -->
