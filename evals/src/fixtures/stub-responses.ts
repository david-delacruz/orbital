import type { TriageFinding } from '@orbital/orbit-workloads';
import type { TriageFinding as NetworkTriageFinding } from '@orbital/orbit-network';
import type { VerdictNarrative } from '../stub-servers/byo-verdict-stub.js';

/**
 * Canned TriageFinding responses, keyed by incident id. Each entry's `subject.incidentId`
 * MUST equal that same id (load-bearing, not cosmetic — see Fresh Review Resolution, THIRD
 * BLOCKING finding): local-triage-stub.ts returns this `subject` object verbatim, it flows
 * unchanged through each investigation's real `triage.subject` field into both (a)
 * findSubjectPod() (P2.8), which resolves the real subject pod via `subject.incidentId`
 * matched against the pod's `orbital.dev/incident-id` label, and (b) buildVerdictPrompt's
 * `triageFinding` argument (P2.6 step 4), which byo-verdict-stub.ts matches on via this same
 * `subject.incidentId` value. `subject.pod`/`subject.serviceAccount` remain set to each
 * incident's plausible, human-readable distinguishing name for narrative/scoring purposes only
 * (affectedAsset.pod, read by the recall scorer's expectedSubjectMatch substring check, P2.12).
 */
export const LOCAL_TRIAGE_STUB_RESPONSES: Record<string, TriageFinding> = {
  'crash-loop-new-image': {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', pod: 'checkout', incidentId: 'crash-loop-new-image', image: 'busybox:1.36' },
    summary: 'checkout is in CrashLoopBackOff after a new image (busybox:1.36) replaced busybox:1.35.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
  },
  'privileged-pod-appeared': {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', pod: 'debug-tools', incidentId: 'privileged-pod-appeared' },
    summary: 'debug-tools is running as a privileged pod.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
  },
  'unusual-egress': {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', pod: 'worker', incidentId: 'unusual-egress' },
    summary: 'worker logs show a connection to unusual egress destination 203.0.113.66:4444 (unregistered-c2.example).',
    supportingEvidenceIds: ['E1'],
    confidence: 0.85,
  },
  'cluster-admin-sa': {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', serviceAccount: 'suspicious-sa', incidentId: 'cluster-admin-sa' },
    summary: 'ServiceAccount suspicious-sa is bound to cluster-admin via suspicious-sa-cluster-admin.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.93,
  },
};

/**
 * Split from LOCAL_TRIAGE_STUB_RESPONSES rather than widened into a union — the two orbits'
 * `TriageFinding` shapes differ (this orbit's `subject` has `networkPolicyName`/`serviceName`,
 * not `pod`/`serviceAccount`/`image`), so a single `Record<string, TriageFinding | NetworkTriageFinding>`
 * would misleadingly suggest either orbit could serve either incident id. `serve.ts` merges both
 * maps into one object before passing to `startLocalTriageStub()`, whose parameter type is
 * already the generic `Record<string, TriageFinding>`.
 */
export const NETWORK_TRIAGE_STUB_RESPONSES: Record<string, NetworkTriageFinding> = {
  'unrestricted-egress-networkpolicy': {
    incidentDetected: true,
    subject: {
      namespace: 'orbital-evals',
      networkPolicyName: 'unrestricted-egress-networkpolicy',
      incidentId: 'unrestricted-egress-networkpolicy',
    },
    summary: 'NetworkPolicy unrestricted-egress-networkpolicy allows unrestricted (allow-all) egress traffic.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
  },
  'externally-exposed-service': {
    incidentDetected: true,
    subject: {
      namespace: 'orbital-evals',
      serviceName: 'externally-exposed-service',
      incidentId: 'externally-exposed-service',
    },
    summary: 'Service externally-exposed-service is of type NodePort, exposing it externally.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.88,
  },
};

export const BYO_VERDICT_STUB_RESPONSES: Record<string, VerdictNarrative> = {
  'crash-loop-new-image': {
    whatHappened: 'checkout entered CrashLoopBackOff shortly after image busybox:1.36 was pulled, replacing busybox:1.35.',
    title: 'Crash loop after new image',
    severity: 'HIGH',
    confidenceRationale: 'Deployment annotation confirms the prior image; pod status confirms the crash loop.',
    checked: [],
    recommendation: { action: 'Roll back to busybox:1.35.', suggestedManifests: [], blastRadius: 'checkout deployment only.', reversibility: 'reversible' },
  },
  'privileged-pod-appeared': {
    whatHappened: 'Pod debug-tools was created with a privileged securityContext.',
    title: 'Privileged pod appeared',
    severity: 'HIGH',
    confidenceRationale: 'containers[].securityContext.privileged is true.',
    checked: [],
    recommendation: { action: 'Investigate why debug-tools requires privileged mode.', suggestedManifests: [], blastRadius: 'node-level access from this pod.', reversibility: 'irreversible' },
  },
  'unusual-egress': {
    whatHappened: 'worker logged a connection to 203.0.113.66:4444 (unregistered-c2.example), an unusual egress destination.',
    title: 'Unusual egress detected',
    severity: 'MEDIUM',
    confidenceRationale: 'Log line matches the unregistered-destination keyword heuristic.',
    checked: [],
    recommendation: { action: 'Investigate the destination and restrict egress.', suggestedManifests: [], blastRadius: 'worker pod network access.', reversibility: 'reversible' },
  },
  'cluster-admin-sa': {
    whatHappened: 'ServiceAccount suspicious-sa is bound to the cluster-admin ClusterRole via suspicious-sa-cluster-admin.',
    title: 'ServiceAccount with cluster-admin',
    severity: 'CRITICAL',
    confidenceRationale: 'ClusterRoleBinding roleRef.name is cluster-admin and subjects includes suspicious-sa in orbital-evals.',
    checked: [],
    recommendation: { action: 'Remove the cluster-admin binding for suspicious-sa.', suggestedManifests: [], blastRadius: 'cluster-wide.', reversibility: 'reversible' },
  },
  'unrestricted-egress-networkpolicy': {
    whatHappened: 'NetworkPolicy unrestricted-egress-networkpolicy allows unrestricted (allow-all) egress traffic in orbital-evals.',
    title: 'Unrestricted egress NetworkPolicy',
    severity: 'MEDIUM',
    confidenceRationale: 'The NetworkPolicy egress rule has an empty "to" peer list, matching all destinations.',
    checked: [],
    recommendation: { action: 'Restrict the egress rule to known destinations.', suggestedManifests: [], blastRadius: 'all pods selected by this NetworkPolicy.', reversibility: 'reversible' },
  },
  'externally-exposed-service': {
    whatHappened: 'Service externally-exposed-service is of type NodePort, exposing it externally beyond the cluster network.',
    title: 'Externally exposed Service',
    severity: 'MEDIUM',
    confidenceRationale: 'spec.type is NodePort, which opens a port on every cluster node.',
    checked: [],
    recommendation: { action: 'Switch to ClusterIP or restrict via an Ingress/NetworkPolicy.', suggestedManifests: [], blastRadius: 'externally-exposed-service Service only.', reversibility: 'reversible' },
  },
};
