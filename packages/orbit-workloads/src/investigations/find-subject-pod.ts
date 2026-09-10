interface PodSummary {
  name?: string;
  labels?: Record<string, string>;
  serviceAccountName?: string;
  [key: string]: unknown;
}

/**
 * Filters the full list_pods response array — which, since all 4 eval incidents share one
 * `orbital-evals` namespace, contains every planted pod, not just this investigation's own
 * subject — down to the single pod object this investigation's own triage finding actually
 * resolved as its subject. This is what evidence[].rawFields embeds (never the full array):
 * a verdict's evidence should cite the specific pod/object it is about, not every pod in the
 * namespace — dumping the whole namespace's pod list would also let a real BYO model's
 * verdict prompt accidentally reference an unrelated pod, distracting or confusing the
 * narrative it authors.
 *
 * PRIMARY (production) path: trust real-identity name equality, exactly like `affectedAsset`
 * already does (`docs/plans/2026-09-09-plan-phase-2-workloads-orbit-plan.md` risk table) — a
 * real model reports the real pod/serviceAccount name it was actually shown in its own
 * `clusterData` input, so `subject.pod`/`subject.serviceAccount` name-equality resolves
 * correctly outside the eval harness, where `subject.incidentId` is never populated at all.
 * Pod-subject investigations match `p.name === subject.pod`; the serviceAccount-only
 * investigation (service-account-cluster-admin, which has no pod subject) matches
 * `p.serviceAccountName === subject.serviceAccount`.
 *
 * SECONDARY/FALLBACK path: the `orbital.dev/incident-id` pod label (`subject.incidentId`) is
 * tried only when the primary real-identity match finds nothing. This exists purely to route
 * around a limitation of the eval harness's static stub fixture
 * (`evals/src/fixtures/stub-responses.ts`): a hardcoded literal pod name (e.g. `'checkout'`)
 * can never predict Kubernetes' real, ReplicaSet-generated pod name for a Deployment-backed
 * incident (e.g. `checkout-7d9f4c9b8-x2k1p`), while the real `orbital.dev/incident-id` label is
 * inherited onto that same pod verbatim from the Deployment's pod template regardless of the
 * pod's own generated name. Preserving this fallback keeps the eval harness's existing static
 * fixtures passing unchanged; it never runs in production since a real model never populates
 * `subject.incidentId`.
 *
 * Returns {} — never the full array — when neither path resolves a pod.
 */
export function findSubjectPod(
  pods: PodSummary[],
  subject: { incidentId?: string; pod?: string; serviceAccount?: string },
): PodSummary {
  if (subject.pod) {
    const match = pods.find((p) => p.name === subject.pod);
    if (match) return match;
  }
  if (subject.serviceAccount) {
    const matches = pods.filter((p) => p.serviceAccountName === subject.serviceAccount);
    if (matches.length > 1) {
      // Same fail-safe (not fail-closed) convention as the incidentId fallback branch below:
      // multiple pods sharing one serviceAccountName is a common, legitimate shape (e.g.
      // several replicas of one Deployment sharing one ServiceAccount), so first-match-wins is
      // kept, but the ambiguity must be visible to an operator rather than silently attaching
      // security-relevant evidence (this matcher feeds service-account-cluster-admin) to
      // whichever pod the k8s API happened to list first.
      console.warn(
        `[findSubjectPod] ${matches.length} pods share the serviceAccountName ` +
          `"${subject.serviceAccount}" — using the first match ("${matches[0]?.name}"); ` +
          'evidence may be attached to the wrong pod.',
      );
    }
    if (matches[0]) return matches[0];
  }

  if (subject.incidentId) {
    const matches = pods.filter((p) => p.labels?.['orbital.dev/incident-id'] === subject.incidentId);
    if (matches.length > 1) {
      // Fail-safe, not fail-closed: first-match-wins is kept (a real cluster where two
      // workloads accidentally share an incident-id label value should still produce a
      // verdict), but the ambiguity must be visible to an operator rather than silently
      // attaching evidence to whichever pod happened to sort first.
      console.warn(
        `[findSubjectPod] ${matches.length} pods share the orbital.dev/incident-id label ` +
          `"${subject.incidentId}" — using the first match ("${matches[0]?.name}"); ` +
          'evidence may be attached to the wrong pod.',
      );
    }
    if (matches[0]) return matches[0];
  }
  return {};
}
