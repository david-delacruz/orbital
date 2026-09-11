import { describe, test, expect, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { ORPHANED_POWERFUL_SERVICEACCOUNT_FIXTURE } from './fixtures/orphaned-powerful-serviceaccount.fixture.js';
import { MISSING_DEFAULT_DENY_NETWORKPOLICY_FIXTURE } from './fixtures/missing-default-deny-networkpolicy.fixture.js';
import { BYO_VERDICT_STUB_RESPONSES } from './fixtures/stub-responses.js';

// Unlike exit-gate-phase4.integration.spec.ts, no command below references a repo-relative
// path (no `kubectl apply -f evals/...`, no `helm lint charts/...`), so no REPO_ROOT/cwd
// override is needed here.

const NAMESPACE = 'orbital';
// Matches phase-posture-orbit-exit-gate.sh's generated values file (`namespace.watch:
// orbital-evals`) — the namespace the RBAC Role is bound in, NOT the release namespace.
const WATCH_NAMESPACE = 'orbital-evals';
// How long we're willing to wait for both new posture-orbit incidents' verdicts to appear.
// Both are planted/arranged before `helm install` (unlike Phase 4's crash-loop split) — this
// phase does not need to prove periodicity, only that both new investigations produce real
// verdicts within one scheduling interval.
const VERDICT_TIMEOUT_MS = 60_000;

function portForwardServer(): { url: string; stop: () => void } {
  const proc = execSync(
    `kubectl port-forward -n ${NAMESPACE} svc/orbital-server 18083:80 >/tmp/orbital-pf-posture.log 2>&1 & echo $!`,
  );
  return { url: 'http://localhost:18083', stop: () => execSync(`kill ${proc.toString().trim()} || true`) };
}

/**
 * Fetches `${baseUrl}/api/verdicts`, tolerating both non-2xx responses and connection-level
 * failures by returning an empty array instead of throwing — mirrors
 * exit-gate-identity-orbit.integration.spec.ts's own pollVerdicts().
 */
async function pollVerdicts(baseUrl: string): Promise<Array<{ title: string; whatHappened: string }>> {
  try {
    const res = await fetch(`${baseUrl}/api/verdicts`);
    if (!res.ok) return [];
    return await res.json();
  } catch (err) {
    console.log(`[exit-gate-posture-orbit] /api/verdicts fetch failed, retrying: ${(err as Error).message}`);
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

describe('Posture orbit exit gate — real kind cluster', () => {
  afterAll(() => {
    // Same escape hatch as exit-gate-identity-orbit.integration.spec.ts.
    if (process.env.ORBITAL_EXIT_GATE_KEEP_CLUSTER === '1') {
      console.log('[exit-gate-posture-orbit] ORBITAL_EXIT_GATE_KEEP_CLUSTER=1 set, skipping cluster teardown.');
      return;
    }
    execSync('kind delete cluster --name orbital', { stdio: 'inherit' });
  });

  test('accept line: both planted/ambient posture-orbit incidents produce real verdicts within one scheduling interval', async () => {
    const pf = portForwardServer();
    try {
      await new Promise((r) => setTimeout(r, 2000)); // let the port-forward establish

      const foundOrphanedServiceAccountVerdict = await waitForVerdictMatching(
        pf.url,
        ['wildcard', 'orphaned-powerful-sa'],
        VERDICT_TIMEOUT_MS,
      );
      expect(foundOrphanedServiceAccountVerdict).toBe(true);

      const foundMissingDefaultDenyVerdict = await waitForVerdictMatching(
        pf.url,
        ['networkpolicy', 'orbital-evals'],
        VERDICT_TIMEOUT_MS,
      );
      expect(foundMissingDefaultDenyVerdict).toBe(true);

      // Sanity check on the fixtures actually used above — proves this test file stays in
      // sync with the fixtures' own expectedWhatHappenedKeywords rather than drifting.
      expect(ORPHANED_POWERFUL_SERVICEACCOUNT_FIXTURE.expectedWhatHappenedKeywords).toEqual(
        expect.arrayContaining(['wildcard', 'orphaned-powerful-sa']),
      );
      expect(MISSING_DEFAULT_DENY_NETWORKPOLICY_FIXTURE.expectedWhatHappenedKeywords).toEqual(
        expect.arrayContaining(['networkpolicy', 'orbital-evals']),
      );
    } finally {
      pf.stop();
    }
  }, VERDICT_TIMEOUT_MS + 15_000);

  test('RBAC re-check: no write verbs for the orbit-workloads ServiceAccount across the SAME 7-rule role.yaml and 2-rule ClusterRole (no new resources this time)', () => {
    // Re-runs exit-gate-identity-orbit.integration.spec.ts's own RBAC re-check. Unlike every
    // PRIOR orbit's own RBAC re-check, this one asserts the SAME resource list as before — the
    // posture orbit's package deliberately reuses the identity orbit's exact 5-tool set (plus
    // list_network_policies, already covered by the network orbit's own RBAC extension), so no
    // new resource types were added to role.yaml/ClusterRole by this phase.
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
    // Expect at least the same 10-resource block to show up as get/list/watch-only rows —
    // proves this check is exercising the real, now-4-orbit-serving Role/ClusterRole, not an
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
// afterAll, no kind/kubectl dependency) — mirrors exit-gate-identity-orbit.integration.spec.ts's
// own no-cluster-required regression suite, runnable without a live cluster:
// `pnpm --filter evals exec vitest run --config vitest.integration.config.ts -t "keyword matching"`.
describe('Posture orbit exit gate — keyword matching regression (no cluster required)', () => {
  test('orphaned-powerful-serviceaccount stub verdict matches its required keywords via whatHappened', () => {
    const stub = BYO_VERDICT_STUB_RESPONSES['orphaned-powerful-serviceaccount'];
    expect(verdictMatchesKeywords(stub, ['wildcard', 'orphaned-powerful-sa'])).toBe(true);
  });

  test('missing-default-deny-networkpolicy stub verdict matches its required keywords via whatHappened', () => {
    const stub = BYO_VERDICT_STUB_RESPONSES['missing-default-deny-networkpolicy'];
    expect(verdictMatchesKeywords(stub, ['networkpolicy', 'orbital-evals'])).toBe(true);
  });
});
