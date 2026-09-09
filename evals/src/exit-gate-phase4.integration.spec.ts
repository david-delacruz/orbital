import { describe, test, expect } from 'vitest';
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
        // Tolerate non-200s (e.g. a not-yet-ready port-forward or a still-starting server pod
        // returning 502/504) as "not found yet" rather than parsing a non-JSON error body —
        // this loop's job is to poll until the real pipeline produces a verdict, not to fail
        // fast on transient startup noise.
        const res = await fetch(`${pf.url}/api/verdicts`);
        if (res.ok) {
          const verdicts = await res.json();
          found = verdicts.some((v: { title: string }) => v.title.toLowerCase().includes('crash'));
        }
        if (!found) await new Promise((r) => setTimeout(r, 3000));
      }
      expect(found).toBe(true);
    } finally {
      pf.stop();
    }
  }, 90_000);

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
      "--set 'models.byo.networkPolicy.namespaceSelector.kubernetes\\.io/metadata\\.name=default'";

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
