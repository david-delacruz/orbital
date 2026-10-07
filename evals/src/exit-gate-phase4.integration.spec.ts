import { describe, test, expect, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import * as path from 'node:path';

// `pnpm --filter evals exec vitest run ...` (Step 3's own run command) sets `process.cwd()`
// to `evals/`, not the repo root — plan_v1.md's literal `charts/orbital` relative path only
// resolves correctly from the repo root. `evals/` is a direct child of the repo root (sibling
// of `charts/`, confirmed by `pnpm-workspace.yaml`'s layout), so `cwd: REPO_ROOT` on every
// `execSync` call below makes the chart path resolve regardless of the caller's own cwd.
const REPO_ROOT = path.resolve(process.cwd(), '..');

const NAMESPACE = 'orbital';
// Matches Step 1's generated values file (`namespace.watch: orbital-evals`), i.e. the
// namespace `{{ include "orbital.watchNamespace" . }}` actually resolves to for this exit
// gate — the namespace the RBAC Role (P4.8 Step 5) is bound in, NOT the release namespace
// (`orbital`) `kubectl auth can-i` defaults to when no `-n` is given.
const WATCH_NAMESPACE = 'orbital-evals';
const SCHEDULE_INTERVAL_MS = 15_000;
// How long we're willing to wait for the orchestrator's ONE-TIME immediate startup run
// (`packages/orchestrator/src/main.ts`'s `await triggerRun(runConfig)` fired BEFORE
// `startScheduler(intervalMs, runConfig)` — a deliberate P4.5 fix for a different race) to
// complete and produce verdicts for the 3 incidents planted before `helm install`
// (`phase4-exit-gate.sh` deliberately withholds `crash-loop-new-image.yaml` — see below).
// Generous relative to the empirically observed ~3.5-3.8s full investigation run, to absorb
// real pod-startup and port-forward jitter.
const STARTUP_RUN_TIMEOUT_MS = 60_000;
// Margin added on top of the configured scheduling interval when waiting for the periodic tick
// that must discover the crash-loop incident planted only AFTER the immediate run has settled.
const SCHEDULE_MARGIN_MS = 30_000;

function portForwardServer(): { url: string; stop: () => void } {
  // Assumes a single `orbital-server` Service (P4.9); a fixed local port keeps this
  // reproducible across runs on a machine with the port free.
  const proc = execSync(
    `kubectl port-forward -n ${NAMESPACE} svc/orbital-server 18080:80 >/tmp/orbital-pf.log 2>&1 & echo $!`,
  );
  return { url: 'http://localhost:18080', stop: () => execSync(`kill ${proc.toString().trim()} || true`) };
}

/**
 * Fetches `${baseUrl}/api/verdicts`, tolerating BOTH non-2xx responses (transient port-forward
 * / pod-startup noise — e.g. 502/504 from a still-starting server pod) AND connection-level
 * failures (`ECONNREFUSED` / undici's generic "fetch failed", e.g. `kubectl port-forward`'s
 * local listener not open yet) by returning an empty array instead of throwing. Callers treat
 * an empty array as "not found yet" and keep polling until their own deadline — a genuine
 * failure to ever find the expected verdict is reported by the caller's final `expect`, not by
 * an opaque uncaught rejection escaping the polling loop.
 */
async function pollVerdicts(baseUrl: string): Promise<Array<{ title: string }>> {
  try {
    const res = await fetch(`${baseUrl}/api/verdicts`);
    if (!res.ok) return [];
    return await res.json();
  } catch (err) {
    console.log(`[exit-gate] /api/verdicts fetch failed, retrying: ${(err as Error).message}`);
    return [];
  }
}

describe('Phase 4 exit gate — real kind cluster', () => {
  afterAll(() => {
    // Automated cluster teardown (REM-FIX P4.11, user-approved convention change from Phase
    // 2/3's manual-teardown convention). This `afterAll` — not a trap in `phase4-exit-gate.sh`
    // — is the correct layer: the script only ever sets up the cluster and exits BEFORE this
    // spec runs (`bash phase4-exit-gate.sh && vitest run ...` is two separate processes), so a
    // trap on the script's own EXIT would tear the cluster down immediately after setup, before
    // any test executed against it. This hook runs once, after all tests in this file finish
    // (pass or fail), making it the true last step of the whole exit-gate invocation.
    // Escape hatch: set ORBITAL_EXIT_GATE_KEEP_CLUSTER=1 to skip teardown and inspect a failed
    // run's cluster state by hand.
    if (process.env.ORBITAL_EXIT_GATE_KEEP_CLUSTER === '1') {
      console.log('[exit-gate] ORBITAL_EXIT_GATE_KEEP_CLUSTER=1 set, skipping cluster teardown.');
      return;
    }
    // Explicit --name orbital only — never a bare `kind delete cluster`, which could default to
    // (and destroy) an unrelated cluster such as `thaamiru-sandbox`.
    execSync('kind delete cluster --name orbital', { stdio: 'inherit' });
  });

  test('accept line 1+2: helm install brings up the stack and the periodic scheduler discovers a newly-planted incident within one scheduling interval', async () => {
    const pf = portForwardServer();
    try {
      await new Promise((r) => setTimeout(r, 2000)); // let the port-forward establish

      // Phase A: wait for the orchestrator's ONE-TIME immediate startup run to complete, using
      // the verdicts from the 3 incidents already planted before `helm install` (see
      // `phase4-exit-gate.sh`) as the observable completion signal — NOT a fixed sleep, and NOT
      // the crash-loop incident itself, which must not exist yet for the periodicity proof
      // below to mean anything.
      const startupDeadline = Date.now() + STARTUP_RUN_TIMEOUT_MS;
      let startupSettled = false;
      let crashAlreadyPresent = false;
      while (Date.now() < startupDeadline && !startupSettled) {
        const verdicts = await pollVerdicts(pf.url);
        crashAlreadyPresent = verdicts.some((v) => v.title.toLowerCase().includes('crash'));
        startupSettled = verdicts.length > 0;
        if (!startupSettled) await new Promise((r) => setTimeout(r, 2000));
      }
      expect(startupSettled).toBe(true);
      // Sanity check on this test's own precondition: if this ever fires, `phase4-exit-gate.sh`
      // regressed and planted `crash-loop-new-image.yaml` too early, which would make the
      // periodicity proof below meaningless (the exact CRITICAL bug this REM-FIX addresses).
      expect(crashAlreadyPresent).toBe(false);

      // Phase B: only NOW plant the crash-loop incident. Because it did not exist during the
      // immediate startup run confirmed above, the ONLY way it can be found is the periodic
      // `setInterval` tick started by `startScheduler()` actually firing — this is what proves
      // the periodic scheduler genuinely works, not just that some investigation ran once.
      execSync('kubectl apply -f evals/src/incidents/crash-loop-new-image.yaml', { cwd: REPO_ROOT });
      const tickDeadline = Date.now() + SCHEDULE_INTERVAL_MS + SCHEDULE_MARGIN_MS;
      let found = false;
      while (Date.now() < tickDeadline && !found) {
        const verdicts = await pollVerdicts(pf.url);
        found = verdicts.some((v) => v.title.toLowerCase().includes('crash'));
        if (!found) await new Promise((r) => setTimeout(r, 3000));
      }
      expect(found).toBe(true);
    } finally {
      pf.stop();
    }
  }, STARTUP_RUN_TIMEOUT_MS + SCHEDULE_INTERVAL_MS + SCHEDULE_MARGIN_MS + 15_000);

  test('accept line 3: helm lint and a kubeconform check pass', () => {
    // P4.8's REM-FIX (commit `c3d8e2d`) added `fail`-guards to networkpolicy.yaml: whenever
    // `models.{local,byo}.baseUrl` is set, the matching `networkPolicy.podSelector` AND
    // `networkPolicy.namespaceSelector` must also be set, or the template render fails fast.
    // These are P4.9's own corrected `--set` overrides (plan Step 3-5, lines ~2054-2088) that
    // satisfy both guards for both models — NOT the plan's stale P4.11 Step 2 draft (baseUrl
    // only), which predates the P4.8 guard and fails template rendering as written.
    // The `namespaceSelector` overrides MUST be single-quoted: `execSync` runs this string
    // through `/bin/sh -c`, and an unquoted `\.` has its backslash stripped by the shell
    // before Helm ever sees it — Helm's own `--set` parser then treats the literal `.` as a
    // key-nesting separator (producing a malformed nested `kubernetes: { ... }` object instead
    // of the flat `kubernetes.io/metadata.name` key), which fails kubeconform's schema check.
    // Confirmed by running the unquoted form directly: it renders a nested object and
    // kubeconform then reports "got object, want null or string".
    const setOverrides =
      '--set models.local.baseUrl=http://x ' +
      '--set models.local.networkPolicy.podSelector.app=local-model ' +
      "--set 'models.local.networkPolicy.namespaceSelector.kubernetes\\.io/metadata\\.name=default' " +
      '--set models.byo.baseUrl=http://y ' +
      '--set models.byo.networkPolicy.podSelector.app=byo-model ' +
      "--set 'models.byo.networkPolicy.namespaceSelector.kubernetes\\.io/metadata\\.name=default' " +
      // An offline render cannot detect the API server address (ADR 0012), so give it explicitly.
      "--set 'network.apiServer.cidrs={10.96.0.1/32}'";

    const lintOut = execSync(`helm lint charts/orbital ${setOverrides}`, { cwd: REPO_ROOT }).toString();
    expect(lintOut).toContain('0 chart(s) failed');

    const templateOut = execSync(`helm template orbital charts/orbital ${setOverrides}`, {
      cwd: REPO_ROOT,
    }).toString();
    execSync('kubeconform -strict -summary', { input: templateOut, cwd: REPO_ROOT });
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
    // `kubectl auth can-i --list` always includes these three resources with verb `create` for
    // EVERY authenticated principal in any Kubernetes cluster — they come from the built-in
    // `system:basic-user`/`system:public-info-viewer` ClusterRoleBindings bound to
    // `system:authenticated`, not from this chart's own `orbit-workloads` Role/ClusterRole
    // (charts/orbital/templates/role.yaml, clusterrole.yaml). Excluding them here still checks
    // every resource this chart actually grants (pods, pods/log, events, deployments.apps,
    // rolebindings, clusterrolebindings) for write verbs.
    const builtinSelfReviewResources = [
      'selfsubjectreviews.authentication.k8s.io',
      'selfsubjectaccessreviews.authorization.k8s.io',
      'selfsubjectrulesreviews.authorization.k8s.io',
    ];
    const lines = out
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('Resources'))
      .filter((l) => !builtinSelfReviewResources.some((r) => l.startsWith(r)));
    for (const line of lines) {
      for (const verb of writeVerbs) {
        expect(line.includes(verb)).toBe(false);
      }
    }
  });
});
