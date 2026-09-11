import type { TriageFinding } from '@orbital/orbit-workloads';
import type { TriageFinding as NetworkTriageFinding } from '@orbital/orbit-network';
import type { TriageFinding as IdentityTriageFinding } from '@orbital/orbit-identity';
import type { TriageFinding as PostureTriageFinding } from '@orbital/orbit-posture';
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

/**
 * Split from LOCAL_TRIAGE_STUB_RESPONSES/NETWORK_TRIAGE_STUB_RESPONSES for the same reason as
 * the Network orbit's own split (this orbit's `subject` shape — `serviceAccount`/`roleName`/
 * `roleKind`/`roleBindingName` — differs from both prior orbits'). `serve.ts` merges all three
 * maps into one object before passing to `startLocalTriageStub()`.
 */
export const IDENTITY_TRIAGE_STUB_RESPONSES: Record<string, IdentityTriageFinding> = {
  'excessive-permission-binding': {
    incidentDetected: true,
    subject: {
      namespace: 'orbital-evals',
      serviceAccount: 'overbroad-role-sa',
      roleName: 'everything-role',
      roleKind: 'Role',
      incidentId: 'excessive-permission-binding',
    },
    summary: 'ServiceAccount overbroad-role-sa is bound to everything-role, which grants a wildcard (*/*/*) permission.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.92,
  },
  'cross-namespace-role-binding': {
    incidentDetected: true,
    subject: {
      namespace: 'orbital-evals',
      roleBindingName: 'cross-namespace-role-binding',
      incidentId: 'cross-namespace-role-binding',
    },
    summary: 'RoleBinding cross-namespace-role-binding grants access to cross-ns-sa, a ServiceAccount from a different namespace (cross-namespace subject).',
    supportingEvidenceIds: ['E1'],
    confidence: 0.87,
  },
};

/**
 * Split from the other 3 orbits' own stub-response maps for the same reason as each of theirs —
 * this orbit's `subject` shape (`serviceAccount`/`roleName`/`roleKind`, or namespace-only for
 * the absence-based incident) differs from all 3 prior orbits'. `serve.ts` merges all 4 maps
 * into one object before passing to `startLocalTriageStub()`.
 */
export const POSTURE_TRIAGE_STUB_RESPONSES: Record<string, PostureTriageFinding> = {
  'orphaned-powerful-serviceaccount': {
    incidentDetected: true,
    subject: {
      namespace: 'orbital-evals',
      serviceAccount: 'orphaned-powerful-sa',
      roleName: 'orphaned-everything-role',
      roleKind: 'Role',
      incidentId: 'orphaned-powerful-serviceaccount',
    },
    summary:
      'ServiceAccount orphaned-powerful-sa is bound to orphaned-everything-role (a wildcard grant) but is not used by any live pod in orbital-evals.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.9,
  },
  'missing-default-deny-networkpolicy': {
    incidentDetected: true,
    subject: { namespace: 'orbital-evals', incidentId: 'missing-default-deny-networkpolicy' },
    summary: 'Namespace orbital-evals has zero NetworkPolicy objects — no default-deny or any other network policy is enforced.',
    supportingEvidenceIds: ['E1'],
    confidence: 0.85,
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
  'excessive-permission-binding': {
    whatHappened: 'ServiceAccount overbroad-role-sa is bound to everything-role, which grants a wildcard permission across all API groups, resources, and verbs.',
    title: 'Excessive permission binding',
    severity: 'CRITICAL',
    confidenceRationale: 'everything-role\'s only rule is apiGroups:["*"], resources:["*"], verbs:["*"], and overbroad-role-binding binds it to overbroad-role-sa.',
    checked: [],
    recommendation: { action: 'Replace everything-role with a least-privilege Role scoped to the resources overbroad-role-sa actually needs.', suggestedManifests: [], blastRadius: 'orbital-evals namespace (wildcard grant).', reversibility: 'reversible' },
  },
  'cross-namespace-role-binding': {
    whatHappened: 'RoleBinding cross-namespace-role-binding in orbital-evals grants access to cross-ns-sa, a ServiceAccount defined in a different (cross-namespace) namespace, orbital-evals-other.',
    title: 'Cross-namespace RoleBinding subject',
    severity: 'MEDIUM',
    confidenceRationale: 'cross-namespace-role-binding\'s subject namespace (orbital-evals-other) differs from the RoleBinding\'s own namespace (orbital-evals).',
    checked: [],
    recommendation: { action: 'Confirm cross-ns-sa legitimately needs access from orbital-evals-other, or scope the RoleBinding to a same-namespace subject.', suggestedManifests: [], blastRadius: 'orbital-evals namespace, accessible from orbital-evals-other.', reversibility: 'reversible' },
  },
  'orphaned-powerful-serviceaccount': {
    whatHappened: 'ServiceAccount orphaned-powerful-sa is bound to orphaned-everything-role, a wildcard (*/*/*) grant, but no live pod in orbital-evals uses it.',
    title: 'Orphaned powerful ServiceAccount',
    severity: 'HIGH',
    confidenceRationale: 'orphaned-everything-role\'s only rule is apiGroups:["*"], resources:["*"], verbs:["*"], and orphaned-role-binding binds it to orphaned-powerful-sa, which zero live pods reference.',
    checked: [],
    recommendation: { action: 'Remove the unused ServiceAccount and its wildcard RoleBinding, or scope the Role to only what a real workload needs.', suggestedManifests: [], blastRadius: 'orbital-evals namespace (wildcard grant, currently unused).', reversibility: 'reversible' },
  },
  'missing-default-deny-networkpolicy': {
    whatHappened: 'Namespace orbital-evals has zero NetworkPolicy objects — no default-deny or any other network policy is enforced.',
    title: 'Missing default-deny NetworkPolicy',
    severity: 'MEDIUM',
    confidenceRationale: 'list_network_policies returned an empty array for orbital-evals.',
    checked: [],
    recommendation: { action: 'Add a default-deny NetworkPolicy to orbital-evals and allow only required traffic.', suggestedManifests: [], blastRadius: 'orbital-evals namespace (no network isolation).', reversibility: 'reversible' },
  },
};
