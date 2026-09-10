interface PodSummary {
  name?: string;
  labels?: Record<string, string>;
  serviceAccountName?: string;
  [key: string]: unknown;
}

/**
 * Filters the full list_pods response array — which, since all planted eval incidents share
 * one `orbital-evals` namespace, contains every planted pod, not just this investigation's own
 * subject — down to the single pod object this investigation's own triage finding actually
 * resolved as its subject. This is what evidence[].rawFields embeds (never the full array).
 *
 * Own copy per the RBAC-isolation constraint (orbit-identity cannot import orbit-workloads'
 * internal helper) — exact duplicate of packages/orbit-workloads/src/investigations/
 * find-subject-pod.ts.
 *
 * PRIMARY (production) path: trust real-identity name equality — a real model reports the
 * real pod/serviceAccount name it was actually shown in its own clusterData input.
 * SECONDARY/FALLBACK path: the `orbital.dev/incident-id` pod label (`subject.incidentId`) is
 * tried only when the primary real-identity match finds nothing, purely to route around the
 * eval harness's static stub fixture limitation. Never runs in production since a real model
 * never populates `subject.incidentId`.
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
      // kept, but the ambiguity must be visible to an operator.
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
      // Fail-safe, not fail-closed: first-match-wins is kept, but the ambiguity must be
      // visible to an operator rather than silently attaching evidence to whichever pod
      // happened to sort first.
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
