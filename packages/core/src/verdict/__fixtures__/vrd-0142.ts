import type { Verdict } from '../verdict.js';

// Matches docs/screens/verdict-detail-fields.md's VRD-0142 example field-for-field.
export const vrd0142Fixture: Verdict = {
  id: 'VRD-0142',
  severity: 'HIGH',
  confidence: 0.86,
  confidenceRationale:
    'Three independent orbits agree and the sequence matches a known pattern. Held back from 0.9+ because the destination domain has no external reputation yet and the user has not been contacted.',
  status: 'Open',
  issuedAt: '2026-09-09T14:06:00.000Z',
  title: 'Possible compromise of pod `payments-api-7d9f` in `prod`',
  whatHappened:
    "An interactive shell was opened into payments-api-7d9f by a user who has never exec'd into prod, followed by an unrecognized outbound connection to a domain with no baseline.",
  timeline: [
    {
      time: '14:02',
      orbit: 'Identity',
      summary: 'Interactive `exec` into the pod by `jsmith@...`',
      detail: 'First exec by this user in `prod` in 90 days. Previous 14 execs were all in `staging`.',
      evidenceRef: 'E1',
    },
    {
      time: '14:03',
      orbit: 'Network',
      summary: 'Outbound connection to a never-seen domain',
      detail: 'DNS lookup and egress flow to a destination with no prior baseline for this workload.',
      evidenceRef: 'E2',
    },
    {
      time: '14:06',
      orbit: 'Orchestrator',
      summary: 'Correlated identity and network findings into a single verdict',
      // no evidenceRef -- the final orchestrator correlating entry has none
      detail: 'No new evidence collected at this step; this entry summarizes the correlation itself.',
    },
  ],
  evidence: [
    {
      id: 'E1',
      source: 'Kubernetes audit log',
      timestamp: '2026-09-09T14:02:11.000Z',
      rawFields: { verb: 'create', subresource: 'exec', user: 'jsmith@...', namespace: 'prod', pod: 'payments-api-7d9f' },
      rawEventRef: 'k8s-audit://prod/2026-09-09T14:02:11.000Z/exec',
    },
    {
      id: 'E2',
      source: 'Hubble flow + DNS',
      timestamp: '2026-09-09T14:03:02.000Z',
      rawFields: { srcPod: 'payments-api-7d9f', dstDomain: 'unseen-domain.example', dstPort: 443, protocol: 'TCP' },
      rawEventRef: 'hubble://flows/2026-09-09T14:03:02.000Z',
    },
  ],
  checked: [
    {
      claim: 'Image signature verified.',
      reason: "Cosign signature valid; digest matches this morning's deployment `payments-api-7d9f`.",
      reassuring: true,
    },
    {
      claim: 'Domain not on threat lists.',
      reason: 'The absence is not reassuring -- newly registered domains are rarely on threat lists yet.',
      reassuring: false,
    },
  ],
  recommendation: {
    action:
      "Isolate the pod with an egress `NetworkPolicy`, capture its filesystem for forensics, then delete it and let the Deployment replace it. Rotate the `payments-api` service account token and ask `jsmith@...` to confirm the session.",
    suggestedManifests: [
      {
        name: 'isolate-payments-api-7d9f-networkpolicy.yaml',
        content: '# NetworkPolicy manifest content placeholder',
        type: 'reversible',
        undoHint: 'delete the policy',
      },
      {
        name: 'capture-then-replace.sh',
        content: '# capture-then-replace script content placeholder',
        type: 'destructive',
        undoHint: 'step 3 cannot be undone',
      },
    ],
    blastRadius: 'This pod only. Service account can read `ConfigMaps` in `prod`, no Secrets. Two sibling replicas unaffected.',
    reversibility: 'partially_reversible',
    reversibilityNote:
      'Isolating the pod with a NetworkPolicy and rotating the service account token are both reversible. Deleting the pod is not -- its ephemeral filesystem is gone once the forensic capture step completes and the Deployment replaces it.',
  },
  affectedAsset: {
    pod: 'payments-api-7d9f',
    namespace: 'prod',
    node: 'node-12',
    image: 'registry.example/payments-api@sha256:abc123',
    serviceAccount: 'payments-api',
    owner: 'payments-team',
    replicas: '3 · 2 nominal',
  },
  investigationTrace: {
    durationSeconds: 41,
    costEur: 0.31,
    steps: [
      { tier: 'SLM', description: "Local triage flagged E1 as anomalous against the user's 90-day exec baseline. Escalated.", durationSeconds: 0.4 },
      { tier: 'LLM', actor: 'Workloads', description: "Pulled the pod's process tree and diffed it against the image manifest.", durationSeconds: 11 },
      { tier: 'LLM', actor: 'Workloads', description: 'Verified the cosign signature and checked the debug-image allowlist.', durationSeconds: 8 },
      { tier: 'LLM', actor: 'Workloads', description: 'Compared cgroup CPU against the 14-day baseline and the sibling replicas.', durationSeconds: 6 },
      { tier: 'LLM', actor: 'Orchestrator', description: 'Checked Git, rollouts and CronJobs, then wrote the verdict and the manifests.', durationSeconds: 16 },
    ],
  },
  relatedVerdicts: [
    {
      id: 'VRD-0141',
      title: 'Unusual exec pattern flagged for `jsmith@...`',
      orbit: 'Identity',
      severity: 'MEDIUM',
      issuedAt: '2026-09-08T09:12:00.000Z',
      relation: 'same user',
    },
  ],
  confidenceFactors: [
    { delta: -0.08, reason: 'the user has not been asked to confirm the session' },
    { delta: -0.06, reason: 'no Network orbit in v1, so the destination is unverified' },
  ],
};
