import { findSubjectPod } from './find-subject-pod.js';

interface ContainerStatus {
  ready?: boolean;
  restartCount?: number;
  state?: { waiting?: { reason?: string }; terminated?: { reason?: string } };
}

interface PodRecord {
  name?: string;
  phase?: string;
  containerStatuses?: ContainerStatus[];
  labels?: Record<string, string>;
  serviceAccountName?: string;
  [key: string]: unknown;
}

const MAX_UNHEALTHY_PODS = 20;

function problemOf(pod: PodRecord): string | undefined {
  const statuses = pod.containerStatuses ?? [];
  for (const s of statuses) {
    const reason = s.state?.waiting?.reason ?? s.state?.terminated?.reason;
    if (reason && reason !== 'Completed') return reason;
  }
  if (pod.phase && pod.phase !== 'Running' && pod.phase !== 'Succeeded') return pod.phase;
  if (statuses.some((s) => !s.ready) && pod.phase !== 'Succeeded') return 'not ready';
  return undefined;
}

/** What a workloads verdict records as its evidence.
 *
 *  When the model's named subject resolves to a pod, that pod is the evidence, unchanged. When it
 *  does not (the model abbreviated or invented a name, or the finding is about several pods), the
 *  old behaviour stored `{}`: a verdict with an empty snapshot nobody could check. Now the evidence
 *  states that the subject was not found and records what the agent could actually see: how many
 *  pods exist and which are unhealthy (name, phase, readiness, restarts, reason only; no labels,
 *  annotations or specs), capped at 20. */
export function subjectPodEvidence(
  pods: PodRecord[],
  subject: { incidentId?: string; pod?: string; serviceAccount?: string },
): Record<string, unknown> {
  const match = findSubjectPod(pods, subject);
  if (Object.keys(match).length > 0) return match;
  const unhealthy = pods
    .map((pod) => ({ pod, problem: problemOf(pod) }))
    .filter((p): p is { pod: PodRecord; problem: string } => p.problem !== undefined)
    .slice(0, MAX_UNHEALTHY_PODS)
    .map(({ pod, problem }) => {
      const statuses = pod.containerStatuses ?? [];
      return {
        name: pod.name,
        phase: pod.phase,
        ready: `${statuses.filter((s) => s.ready).length}/${statuses.length}`,
        restarts: statuses.reduce((n, s) => n + (s.restartCount ?? 0), 0),
        problem,
      };
    });
  return { subjectNotFound: subject.pod ?? subject.serviceAccount ?? null, podsInNamespace: pods.length, unhealthyPods: unhealthy };
}
