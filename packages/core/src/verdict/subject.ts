import { clusterOf } from './cluster.js';
import type { Severity, Verdict } from './verdict.js';

/** The orbit-independent identity of a finding about a service account, or undefined for anything else.
 *
 *  One over-privileged service account is seen by several orbits (Workloads sees the binding, Identity
 *  the permissions, Posture that nothing uses it), and each writes its own verdict. They are the same
 *  problem for the person reading them, so the control room folds them into one card and delivery
 *  alerts once. Only a service account counts as a shared subject: two different issues on the same
 *  pod or in the same namespace (a crash loop and a missing NetworkPolicy) must stay separate, so
 *  pods, owners and namespace-wide findings return undefined.
 *
 *  Browser-safe (no node:crypto): the UI imports it too. */
export function crossOrbitSubject(verdict: Pick<Verdict, 'affectedAsset' | 'cluster'>): string | undefined {
  const { serviceAccount, namespace } = verdict.affectedAsset;
  if (!serviceAccount) return undefined;
  return JSON.stringify([clusterOf(verdict), namespace ?? null, serviceAccount]);
}

/** True when a finding about a service account names a namespace other than the one being investigated.
 *
 *  A ClusterRoleBinding is cluster-wide, so the same binding is read again in every namespace's run and
 *  the model reports it each time. The service account belongs to one namespace, and the run for THAT
 *  namespace is the one that should report it; the others would file the same finding under the wrong
 *  namespace (and, because the code stamps the investigated namespace on the verdict, show a phantom
 *  issue there). The model's claim is used only to skip a run, never to relabel a verdict (ADR 0011 D5).
 *  A missing serviceAccount or namespace never skips. */
export function serviceAccountIsElsewhere(subject: { serviceAccount?: string; namespace?: string }, investigated: string): boolean {
  return Boolean(subject.serviceAccount && subject.namespace && subject.namespace !== investigated);
}

const SEVERITY_RANK: Record<Severity, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

/** Decides whether a verdict should be delivered (Slack, webhook) or is a repeat of one already sent
 *  for the same service account. A later verdict is delivered only when it is MORE severe than what
 *  was sent, or when `ttlMs` has passed. Verdicts without a shared subject always deliver. In memory:
 *  a restart can alert once more, which is the safe direction. */
export class SubjectDeliveryGate {
  private readonly sent = new Map<string, { rank: number; at: number }>();

  constructor(
    private readonly ttlMs: number = 6 * 60 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  shouldDeliver(verdict: Pick<Verdict, 'affectedAsset' | 'cluster' | 'severity'>): boolean {
    const key = crossOrbitSubject(verdict);
    if (key === undefined) return true;
    const at = this.now();
    const rank = SEVERITY_RANK[verdict.severity];
    const prior = this.sent.get(key);
    if (prior && at - prior.at < this.ttlMs && rank <= prior.rank) return false;
    this.sent.set(key, { rank: Math.max(rank, prior && at - prior.at < this.ttlMs ? prior.rank : 0), at });
    return true;
  }
}
