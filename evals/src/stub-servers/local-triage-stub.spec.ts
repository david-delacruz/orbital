import { describe, test, expect, afterEach, vi } from 'vitest';
import { startLocalTriageStub } from './local-triage-stub.js';

// subject.incidentId is the real correlation key findSubjectPod() (P2.8) matches against the
// real orbital.dev/incident-id pod label — see Fresh Review Resolution, THIRD BLOCKING
// finding. subject.pod stays a plausible, human-readable name for narrative/scoring purposes
// only; it is never required to equal the pod's real (possibly generated) name anymore.
const CRASH_LOOP_RESPONSE = { incidentDetected: true, subject: { namespace: 'orbital-evals', pod: 'checkout', incidentId: 'crash-loop-new-image' }, summary: 'checkout is in CrashLoopBackOff after a new image was pulled.', supportingEvidenceIds: ['E1'], confidence: 0.9 };
const PRIVILEGED_RESPONSE = { incidentDetected: true, subject: { namespace: 'orbital-evals', pod: 'debug-tools', incidentId: 'privileged-pod-appeared' }, summary: 'debug-tools is running as a privileged pod.', supportingEvidenceIds: ['E1'], confidence: 0.9 };
const CLUSTER_ADMIN_RESPONSE = { incidentDetected: true, subject: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa', incidentId: 'cluster-admin-sa' }, summary: 'suspicious-sa is bound to cluster-admin.', supportingEvidenceIds: ['E1'], confidence: 0.93 };
const EXCESSIVE_PERMISSION_RESPONSE = { incidentDetected: true, subject: { namespace: 'orbital-evals', serviceAccount: 'overbroad-role-sa', incidentId: 'excessive-permission-binding' }, summary: 'overbroad-role-sa is bound to a wildcard everything-role.', supportingEvidenceIds: ['E1'], confidence: 0.92 };

describe('local triage stub server', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => { await close?.(); close = undefined; });

  test('responds to POST /chat/completions with a canned TriageFinding, matched via the real orbital.dev/incident-id label embedded in list_pods output', async () => {
    const stub = await startLocalTriageStub({ 'crash-loop-new-image': CRASH_LOOP_RESPONSE });
    close = stub.close;

    // Shaped like the real clusterData a crash-loop investigation builds (P2.8): pods carry
    // the real orbital.dev/incident-id label list_pods returns (P2.11), plus deployments/
    // events — the top-level keys only investigateCrashLoopNewImage's fixed tool-call list
    // ever fetches.
    const clusterData = {
      pods: { pods: [{ name: 'checkout-7d9', labels: { app: 'checkout', 'orbital.dev/incident-id': 'crash-loop-new-image' } }] },
      deployments: { deployments: [{ name: 'checkout' }] },
      events: { events: [] },
    };
    const res = await fetch(`${stub.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer stub' },
      body: JSON.stringify({ model: 'stub-model', messages: [{ role: 'system', content: 'preamble' }, { role: 'user', content: JSON.stringify(clusterData) }] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const parsedContent = JSON.parse(body.choices[0].message.content);
    expect(parsedContent.summary).toContain('CrashLoopBackOff');
  });

  test('disambiguates correctly when the shared orbital-evals namespace means list_pods returns EVERY incident\'s orbital.dev/incident-id label, not just the one this request\'s investigation cares about', async () => {
    // This is the exact real-world shape the exit gate (P2.15) hits: all 4 incidents live in
    // one namespace, so list_pods (called by every investigation) returns all 4 planted
    // pods/labels together — a naive "does the id substring appear anywhere" match would be
    // ambiguous. This request's clusterData has ONLY {pods, events} top-level keys (no
    // deployments/logs/clusterRoleBindings), which is investigatePrivilegedPodAppeared's
    // unique fixed tool-call shape (P2.9 row 1) — the stub must select the
    // privileged-pod-appeared response, not crash-loop-new-image, even though BOTH incident
    // ids appear as labels in the pods array.
    const stub = await startLocalTriageStub({
      'crash-loop-new-image': CRASH_LOOP_RESPONSE,
      'privileged-pod-appeared': PRIVILEGED_RESPONSE,
    });
    close = stub.close;

    const clusterData = {
      pods: {
        pods: [
          { name: 'checkout-7d9', labels: { app: 'checkout', 'orbital.dev/incident-id': 'crash-loop-new-image' } },
          { name: 'debug-tools', labels: { app: 'debug-tools', 'orbital.dev/incident-id': 'privileged-pod-appeared' }, containers: [{ securityContext: { privileged: true } }] },
        ],
      },
      events: { events: [] },
    };
    const res = await fetch(`${stub.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'stub-model', messages: [{ role: 'system', content: 'preamble' }, { role: 'user', content: JSON.stringify(clusterData) }] }),
    });
    const body = await res.json();
    const parsedContent = JSON.parse(body.choices[0].message.content);
    expect(parsedContent.summary).toContain('privileged');
  });

  test('does not let cluster-admin-sa steal excessive-permission-binding\'s canned response when both investigations\' clusterData share a top-level "clusterRoleBindings" key and every incident\'s pod label coexists in the shared orbital-evals namespace', async () => {
    // Reproduces the real bug found on a live kind cluster: investigateExcessivePermissionBinding
    // (packages/orbit-identity/src/investigations/excessive-permission-binding.ts) calls
    // list_pods, list_role_bindings, list_cluster_role_bindings, list_roles, and
    // list_cluster_roles — so its clusterData top-level keys are a SUPERSET of
    // investigateServiceAccountClusterAdmin's own {pods, roleBindings, clusterRoleBindings}.
    // cluster-admin-sa's DISAMBIGUATING_KEY ('clusterRoleBindings') is therefore ALSO present
    // in excessive-permission-binding's own request, and — because cluster-admin-sa is
    // registered before excessive-permission-binding — a naive "first candidate with a
    // matching key wins" selection incorrectly serves cluster-admin-sa's canned response here.
    const stub = await startLocalTriageStub({
      'cluster-admin-sa': CLUSTER_ADMIN_RESPONSE,
      'excessive-permission-binding': EXCESSIVE_PERMISSION_RESPONSE,
    });
    close = stub.close;

    // Shaped like investigateExcessivePermissionBinding's real clusterData: every incident's
    // pod (including cluster-admin-sa's over-privileged pod) is visible via list_pods because
    // all incidents share one namespace on the live cluster, plus this investigation's own
    // list_role_bindings/list_cluster_role_bindings/list_roles/list_cluster_roles results.
    const clusterData = {
      pods: {
        pods: [
          { name: 'over-privileged', labels: { app: 'over-privileged', 'orbital.dev/incident-id': 'cluster-admin-sa' } },
          { name: 'overbroad-role-user', labels: { app: 'overbroad-role-user', 'orbital.dev/incident-id': 'excessive-permission-binding' } },
        ],
      },
      roleBindings: { roleBindings: [{ name: 'overbroad-role-binding' }] },
      clusterRoleBindings: { clusterRoleBindings: [{ name: 'suspicious-sa-cluster-admin' }] },
      roles: { roles: [{ name: 'everything-role', rules: [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }] }] },
      clusterRoles: { clusterRoles: [] },
    };
    const res = await fetch(`${stub.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'stub-model', messages: [{ role: 'system', content: 'preamble' }, { role: 'user', content: JSON.stringify(clusterData) }] }),
    });
    const body = await res.json();
    const parsedContent = JSON.parse(body.choices[0].message.content);
    expect(parsedContent.summary).toContain('everything-role');
    expect(parsedContent.subject.incidentId).toBe('excessive-permission-binding');
  });

  test('does not let crash-loop-new-image\'s "deployments" disambiguating key substring-match against a real built-in ClusterRole\'s nested PolicyRule.resources array, stealing excessive-permission-binding\'s own response', async () => {
    // Reproduces the SECOND live-kind-cluster bug (REM-FIX #4): on a real cluster,
    // list_cluster_roles (called by investigateExcessivePermissionBinding) returns ~71 real
    // built-in ClusterRoles, several of which (e.g. system:controller:deployment-controller)
    // have PolicyRule.resources arrays containing the literal string "deployments" — the exact
    // string crash-loop-new-image's DISAMBIGUATING_KEY is keyed on. A substring search over the
    // whole serialized clusterData blob (rather than a genuine top-level-key check) false-matches
    // crash-loop-new-image's rule against excessive-permission-binding's own request, BEFORE
    // excessive-permission-binding's own correct rule ('roles') is ever reached in candidate
    // order.
    const stub = await startLocalTriageStub({
      'crash-loop-new-image': CRASH_LOOP_RESPONSE,
      'excessive-permission-binding': EXCESSIVE_PERMISSION_RESPONSE,
    });
    close = stub.close;

    const clusterData = {
      pods: {
        pods: [
          { name: 'checkout-7d9', labels: { app: 'checkout', 'orbital.dev/incident-id': 'crash-loop-new-image' } },
          { name: 'overbroad-role-user', labels: { app: 'overbroad-role-user', 'orbital.dev/incident-id': 'excessive-permission-binding' } },
        ],
      },
      roleBindings: { roleBindings: [{ name: 'overbroad-role-binding' }] },
      clusterRoleBindings: { clusterRoleBindings: [] },
      roles: { roles: [{ name: 'everything-role', rules: [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }] }] },
      // Real built-in ClusterRole shape (as returned by a live cluster's list_cluster_roles,
      // ~71 entries) — its PolicyRule.resources array contains "deployments" as a substring
      // within a larger real-shaped rule, NOT as a top-level clusterData key.
      clusterRoles: {
        clusterRoles: [
          {
            name: 'system:controller:deployment-controller',
            rules: [
              { apiGroups: ['apps', 'extensions'], resources: ['deployments', 'deployments/status', 'deployments/finalizers'], verbs: ['get', 'list', 'watch', 'update'] },
            ],
          },
        ],
      },
    };
    const res = await fetch(`${stub.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'stub-model', messages: [{ role: 'system', content: 'preamble' }, { role: 'user', content: JSON.stringify(clusterData) }] }),
    });
    const body = await res.json();
    const parsedContent = JSON.parse(body.choices[0].message.content);
    expect(parsedContent.summary).toContain('everything-role');
    expect(parsedContent.subject.incidentId).toBe('excessive-permission-binding');
  });

  test('binds to an explicit port when opts.port is provided (needed for the in-cluster stub Deployment, which must listen on a fixed, known port)', async () => {
    const requestedPort = 41823;
    const stub = await startLocalTriageStub({ 'crash-loop-new-image': CRASH_LOOP_RESPONSE }, { port: requestedPort });
    close = stub.close;

    expect(stub.url).toBe(`http://127.0.0.1:${requestedPort}`);
  });

  test('logs a diagnostic and exits(1) instead of crashing uncaught when the requested port is already bound', async () => {
    const requestedPort = 41825;
    const first = await startLocalTriageStub({}, { port: requestedPort });
    close = first.close;

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await new Promise<void>((resolve) => {
      startLocalTriageStub({}, { port: requestedPort }).catch(() => {});
      setTimeout(resolve, 100);
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy.mock.calls[0]?.[0]).toContain(String(requestedPort));

    exitSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
