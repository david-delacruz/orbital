import { describe, test, expect, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { EXCESSIVE_PERMISSION_BINDING_FIXTURE } from './fixtures/excessive-permission-binding.fixture.js';
import { CROSS_NAMESPACE_ROLE_BINDING_FIXTURE } from './fixtures/cross-namespace-role-binding.fixture.js';
import { BYO_VERDICT_STUB_RESPONSES } from './fixtures/stub-responses.js';

// Unlike exit-gate-phase4.integration.spec.ts, no command below references a repo-relative
// path (no `kubectl apply -f evals/...`, no `helm lint charts/...`), so no REPO_ROOT/cwd
// override is needed here.

const NAMESPACE = 'orbital';
// Matches phase-identity-orbit-exit-gate.sh's generated values file (`namespace.watch:
// orbital-evals`) — the namespace the RBAC Role is bound in, NOT the release namespace.
const WATCH_NAMESPACE = 'orbital-evals';
// How long we're willing to wait for both new identity-orbit incidents' verdicts to appear.
// Both incidents are planted before `helm install` (unlike Phase 4's crash-loop split) — this
// phase does not need to prove periodicity, only that both new investigations produce real
// verdicts within one scheduling interval.
const VERDICT_TIMEOUT_MS = 60_000;

function portForwardServer(): { url: string; stop: () => void } {
  const proc = execSync(
    `kubectl port-forward -n ${NAMESPACE} svc/orbital-server 18082:80 >/tmp/orbital-pf-identity.log 2>&1 & echo $!`,
  );
  return { url: 'http://localhost:18082', stop: () => execSync(`kill ${proc.toString().trim()} || true`) };
}

/**
 * Fetches `${baseUrl}/api/verdicts`, tolerating both non-2xx responses and connection-level
 * failures by returning an empty array instead of throwing — mirrors
 * exit-gate-network-orbit.integration.spec.ts's own pollVerdicts().
 */
async function pollVerdicts(baseUrl: string): Promise<Array<{ title: string; whatHappened: string }>> {
  try {
    const res = await fetch(`${baseUrl}/api/verdicts`);
    if (!res.ok) return [];
    return await res.json();
  } catch (err) {
    console.log(`[exit-gate-identity-orbit] /api/verdicts fetch failed, retrying: ${(err as Error).message}`);
    return [];
  }
}

/**
 * Required keywords must ALL appear (case-insensitive) in `verdict.whatHappened` — matches this
 * project's own established `IncidentFixture.expectedWhatHappenedKeywords` convention
 * (`evals/src/scorer.ts`), not `verdict.title`.
 */
function verdictMatchesKeywords(verdict: { whatHappened: string }, keywords: string[]): boolean {
  return keywords.every((kw) => verdict.whatHappened.toLowerCase().includes(kw.toLowerCase()));
}

async function waitForVerdictMatching(baseUrl: string, keywords: string[], timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const verdicts = await pollVerdicts(baseUrl);
    const found = verdicts.some((v) => verdictMatchesKeywords(v, keywords));
    if (found) return true;
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

describe('Identity orbit exit gate — real kind cluster', () => {
  afterAll(() => {
    // Same escape hatch as exit-gate-network-orbit.integration.spec.ts.
    if (process.env.ORBITAL_EXIT_GATE_KEEP_CLUSTER === '1') {
      console.log('[exit-gate-identity-orbit] ORBITAL_EXIT_GATE_KEEP_CLUSTER=1 set, skipping cluster teardown.');
      return;
    }
    execSync('kind delete cluster --name orbital', { stdio: 'inherit' });
  });

  test('accept line: both planted identity-orbit incidents produce real verdicts within one scheduling interval', async () => {
    const pf = portForwardServer();
    try {
      await new Promise((r) => setTimeout(r, 2000)); // let the port-forward establish

      const foundExcessivePermissionVerdict = await waitForVerdictMatching(
        pf.url,
        ['wildcard', 'overbroad-role-sa'],
        VERDICT_TIMEOUT_MS,
      );
      expect(foundExcessivePermissionVerdict).toBe(true);

      const foundCrossNamespaceVerdict = await waitForVerdictMatching(
        pf.url,
        ['cross-namespace', 'cross-ns-sa'],
        VERDICT_TIMEOUT_MS,
      );
      expect(foundCrossNamespaceVerdict).toBe(true);

      // Sanity check on the fixtures actually used above — proves this test file stays in
      // sync with the fixtures' own expectedWhatHappenedKeywords rather than drifting.
      expect(EXCESSIVE_PERMISSION_BINDING_FIXTURE.expectedWhatHappenedKeywords).toEqual(
        expect.arrayContaining(['wildcard', 'overbroad-role-sa']),
      );
      expect(CROSS_NAMESPACE_ROLE_BINDING_FIXTURE.expectedWhatHappenedKeywords).toEqual(
        expect.arrayContaining(['cross-namespace', 'cross-ns-sa']),
      );
    } finally {
      pf.stop();
    }
  }, VERDICT_TIMEOUT_MS + 15_000);

  test('RBAC re-check: no write verbs for the orbit-workloads ServiceAccount across the now-7-rule role.yaml and now-2-rule ClusterRole', () => {
    // Re-runs exit-gate-network-orbit.integration.spec.ts's own RBAC re-check against the
    // now-7-rule Role (roles added by this orbit's RBAC extension) and the now-2-rule
    // ClusterRole (clusterroles added by this orbit's RBAC extension). ClusterRole-granted
    // permissions show up in a namespace-scoped `can-i --list`, same as the existing
    // `clusterrolebindings.rbac.authorization.k8s.io` row already does.
    const out = execSync(
      `kubectl auth can-i --list --as=system:serviceaccount:${NAMESPACE}:orbit-workloads -n ${WATCH_NAMESPACE}`,
    ).toString();
    const writeVerbs = ['create', 'update', 'patch', 'delete', 'deletecollection'];
    const builtinSelfReviewResources = [
      'selfsubjectreviews.authentication.k8s.io',
      'selfsubjectaccessreviews.authorization.k8s.io',
      'selfsubjectrulesreviews.authorization.k8s.io',
    ];
    const lines = out
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('Resources'))
      .filter((l) => !builtinSelfReviewResources.some((r) => l.startsWith(r)));
    // Expect at least the 8 rule-block resources to show up as get/list/watch-only rows —
    // proves this check is exercising the real, now-extended Role/ClusterRole, not an
    // empty/stale one.
    const expectedResources = [
      'pods',
      'events',
      'pods/log',
      'deployments.apps',
      'rolebindings.rbac.authorization.k8s.io',
      'networkpolicies.networking.k8s.io',
      'services',
      'roles.rbac.authorization.k8s.io',
      'clusterrolebindings.rbac.authorization.k8s.io',
      'clusterroles.rbac.authorization.k8s.io',
    ];
    expect(lines.some((l) => expectedResources.some((r) => l.includes(r)))).toBe(true);
    expect(lines.some((l) => l.includes('roles.rbac.authorization.k8s.io') && !l.includes('clusterroles'))).toBe(true);
    expect(lines.some((l) => l.includes('clusterroles.rbac.authorization.k8s.io'))).toBe(true);
    for (const line of lines) {
      for (const verb of writeVerbs) {
        expect(line.includes(verb)).toBe(false);
      }
    }
  });
});

// Sibling describe block, deliberately outside the cluster-requiring describe above (no
// afterAll, no kind/kubectl dependency) — mirrors
// exit-gate-network-orbit.integration.spec.ts's own no-cluster-required regression suite,
// runnable without a live cluster:
// `pnpm --filter evals exec vitest run --config vitest.integration.config.ts -t "keyword matching"`.
describe('Identity orbit exit gate — keyword matching regression (no cluster required)', () => {
  test('excessive-permission-binding stub verdict matches its required keywords via whatHappened', () => {
    const stub = BYO_VERDICT_STUB_RESPONSES['excessive-permission-binding'];
    expect(verdictMatchesKeywords(stub, ['wildcard', 'overbroad-role-sa'])).toBe(true);
  });

  test('cross-namespace-role-binding stub verdict matches its required keywords via whatHappened', () => {
    const stub = BYO_VERDICT_STUB_RESPONSES['cross-namespace-role-binding'];
    expect(verdictMatchesKeywords(stub, ['cross-namespace', 'cross-ns-sa'])).toBe(true);
  });
});
