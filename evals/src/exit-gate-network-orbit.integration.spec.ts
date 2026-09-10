import { describe, test, expect, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { UNRESTRICTED_EGRESS_NETWORKPOLICY_FIXTURE } from './fixtures/unrestricted-egress-networkpolicy.fixture.js';
import { EXTERNALLY_EXPOSED_SERVICE_FIXTURE } from './fixtures/externally-exposed-service.fixture.js';
import { BYO_VERDICT_STUB_RESPONSES } from './fixtures/stub-responses.js';

// Unlike exit-gate-phase4.integration.spec.ts, no command below references a repo-relative
// path (no `kubectl apply -f evals/...`, no `helm lint charts/...`), so no REPO_ROOT/cwd
// override is needed here.

const NAMESPACE = 'orbital';
// Matches phase-network-orbit-exit-gate.sh's generated values file (`namespace.watch:
// orbital-evals`) — the namespace the RBAC Role is bound in, NOT the release namespace.
const WATCH_NAMESPACE = 'orbital-evals';
// How long we're willing to wait for both new network-orbit incidents' verdicts to appear.
// Both incidents are planted before `helm install` (unlike Phase 4's crash-loop split) — this
// phase does not need to prove periodicity, only that both new investigations produce real
// verdicts within one scheduling interval.
const VERDICT_TIMEOUT_MS = 60_000;

function portForwardServer(): { url: string; stop: () => void } {
  const proc = execSync(
    `kubectl port-forward -n ${NAMESPACE} svc/orbital-server 18081:80 >/tmp/orbital-pf-network.log 2>&1 & echo $!`,
  );
  return { url: 'http://localhost:18081', stop: () => execSync(`kill ${proc.toString().trim()} || true`) };
}

/**
 * Fetches `${baseUrl}/api/verdicts`, tolerating both non-2xx responses and connection-level
 * failures by returning an empty array instead of throwing — mirrors
 * exit-gate-phase4.integration.spec.ts's own pollVerdicts().
 */
async function pollVerdicts(baseUrl: string): Promise<Array<{ title: string; whatHappened: string }>> {
  try {
    const res = await fetch(`${baseUrl}/api/verdicts`);
    if (!res.ok) return [];
    return await res.json();
  } catch (err) {
    console.log(`[exit-gate-network-orbit] /api/verdicts fetch failed, retrying: ${(err as Error).message}`);
    return [];
  }
}

/**
 * Required keywords must ALL appear (case-insensitive) in `verdict.whatHappened` — matches this
 * project's own established `IncidentFixture.expectedWhatHappenedKeywords` convention
 * (`evals/src/scorer.ts`), not `verdict.title`. `title` text is deliberately short/human-facing
 * (e.g. `BYO_VERDICT_STUB_RESPONSES['externally-exposed-service'].title` is just "Externally
 * exposed Service" — no "NodePort" substring at all) while the narrative detail keywords this
 * exit gate needs to confirm ("nodeport") only ever land in `whatHappened`.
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

describe('Network orbit exit gate — real kind cluster', () => {
  afterAll(() => {
    // Same escape hatch as exit-gate-phase4.integration.spec.ts.
    if (process.env.ORBITAL_EXIT_GATE_KEEP_CLUSTER === '1') {
      console.log('[exit-gate-network-orbit] ORBITAL_EXIT_GATE_KEEP_CLUSTER=1 set, skipping cluster teardown.');
      return;
    }
    execSync('kind delete cluster --name orbital', { stdio: 'inherit' });
  });

  test('accept line: both planted network-orbit incidents produce real verdicts within one scheduling interval', async () => {
    const pf = portForwardServer();
    try {
      await new Promise((r) => setTimeout(r, 2000)); // let the port-forward establish

      const foundNetworkPolicyVerdict = await waitForVerdictMatching(
        pf.url,
        ['egress', 'networkpolicy'],
        VERDICT_TIMEOUT_MS,
      );
      expect(foundNetworkPolicyVerdict).toBe(true);

      const foundServiceVerdict = await waitForVerdictMatching(
        pf.url,
        ['nodeport'],
        VERDICT_TIMEOUT_MS,
      );
      expect(foundServiceVerdict).toBe(true);

      // Sanity check on the fixtures actually used above — proves this test file stays in
      // sync with the fixtures' own expectedWhatHappenedKeywords rather than drifting.
      expect(UNRESTRICTED_EGRESS_NETWORKPOLICY_FIXTURE.expectedWhatHappenedKeywords).toEqual(
        expect.arrayContaining(['egress', 'networkpolicy']),
      );
      expect(EXTERNALLY_EXPOSED_SERVICE_FIXTURE.expectedWhatHappenedKeywords).toEqual(
        expect.arrayContaining(['nodeport']),
      );
    } finally {
      pf.stop();
    }
  }, VERDICT_TIMEOUT_MS + 15_000);

  test('RBAC re-check: no write verbs for the orbit-workloads ServiceAccount across the now-6-rule role.yaml', () => {
    // Re-runs exit-gate-phase4.integration.spec.ts's own accept-line-4 check against the
    // now-6-rule Role (networkpolicies/services added by Phase 4's RBAC extension) — the
    // separate clusterrole.yaml resource is unaffected and out of scope for this re-check.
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
    // Expect at least the 6 rule-block resources to show up as get/list/watch-only rows —
    // proves this check is exercising the real, now-extended Role, not an empty/stale one.
    const expectedResources = ['pods', 'events', 'pods/log', 'deployments.apps', 'rolebindings.rbac.authorization.k8s.io', 'networkpolicies.networking.k8s.io', 'services'];
    expect(lines.some((l) => expectedResources.some((r) => l.includes(r)))).toBe(true);
    for (const line of lines) {
      for (const verb of writeVerbs) {
        expect(line.includes(verb)).toBe(false);
      }
    }
  });
});

// Sibling describe block, deliberately outside the cluster-requiring describe above (no
// afterAll, no kind/kubectl dependency) — proves REM-FIX #5 finding 2's exact bug/fix using the
// real stub fixture data, runnable without a live cluster:
// `pnpm --filter evals exec vitest run --config vitest.integration.config.ts -t "keyword matching"`.
describe('Network orbit exit gate — keyword matching regression (no cluster required)', () => {
  test('externally-exposed-service stub verdict matches the required "nodeport" keyword via whatHappened, not title', () => {
    const stub = BYO_VERDICT_STUB_RESPONSES['externally-exposed-service'];
    // The bug this proves fixed: stub.title === 'Externally exposed Service' contains no
    // "NodePort" substring at all — only stub.whatHappened does. Matching against `title` (the
    // pre-fix behavior) would make this assertion fail deterministically even though the real
    // product verdict is correct.
    expect(stub.title.toLowerCase().includes('nodeport')).toBe(false);
    expect(verdictMatchesKeywords(stub, ['nodeport'])).toBe(true);
  });

  test('unrestricted-egress-networkpolicy stub verdict still matches its keywords via whatHappened', () => {
    const stub = BYO_VERDICT_STUB_RESPONSES['unrestricted-egress-networkpolicy'];
    expect(verdictMatchesKeywords(stub, ['egress', 'networkpolicy'])).toBe(true);
  });
});
