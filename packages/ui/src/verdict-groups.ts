import { crossOrbitSubject, type Verdict, type Severity } from '@orbital/core/verdict';

/** One recognised kind of issue. The orchestrator re-issues the same underlying problem every
 *  scheduling tick and the model words each title differently ("Persistent git-ssh Container
 *  BackOff…" / "Recurring git-ssh Container BackOff…"), so exact-title matching leaves a rail of
 *  near-duplicates. A family gives all of them one stable headline.
 *
 *  The rules are a heuristic over the title text, ordered most-specific first. This is a UI-side
 *  stopgap: the durable fix is a deterministic fingerprint stamped on the verdict by the
 *  orchestrator, at which point this table can go. */
interface FamilyRule {
  id: string;
  label: string;
  pattern: RegExp;
}

const FAMILY_RULES: FamilyRule[] = [
  { id: 'git-ssh-backoff', label: 'git-ssh container BackOff', pattern: /git-ssh/i },
  {
    id: 'cross-namespace-access',
    label: 'Cross-namespace access grant',
    pattern: /cross-namespace|rolebinding|\brbac\b/i,
  },
  {
    id: 'network-exposure',
    label: 'Network exposure, no NetworkPolicy',
    pattern: /networkpolic|nodeport|network (?:segmentation|exposure)|unsegmented|pod-to-pod|unrestricted (?:network|egress)/i,
  },
  { id: 'cronjob-warning', label: 'CronJob warning', pattern: /cronjob|unexpectedjob/i },
  { id: 'readiness-probe', label: 'Readiness probe failing', pattern: /readiness|probe/i },
];

export interface VerdictGroup {
  /** Stable across polls: orbit + family (or orbit + normalised title when no family matches). */
  key: string;
  /** Newest report in the group; the one the card opens. */
  latest: Verdict;
  /** Every report in the group, newest first. */
  members: Verdict[];
  count: number;
  /** Highest severity of any member, so a repeat can never hide a worse sibling. */
  severity: Severity;
  /** Short, recognisable headline when a family matched; otherwise the latest title. */
  headline: string;
  /** True when `headline` is a family label and `latest.title` adds specific detail. */
  hasFamily: boolean;
  /** True when the group was formed by the orbit-stamped `fingerprint` (every member is about
   *  the same workload) rather than by the title heuristic. */
  fingerprinted: boolean;
  orbit: string;
  /** Every orbit that reported on the group's subject, newest report first. More than one means the
   *  orbits corroborate each other (e.g. Workloads, Identity and Posture all flag one service account). */
  orbits: string[];
}

const SEVERITY_RANK: Record<Severity, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

export function severityRank(severity: Severity): number {
  return SEVERITY_RANK[severity];
}

function primaryOrbit(v: Verdict): string {
  return v.timeline[0]?.orbit ?? 'Unknown';
}

function familyOf(v: Verdict): FamilyRule | undefined {
  return FAMILY_RULES.find((rule) => rule.pattern.test(v.title));
}

function newestFirst(a: Verdict, b: Verdict): number {
  return a.issuedAt < b.issuedAt ? 1 : a.issuedAt > b.issuedAt ? -1 : 0;
}

/** Groups verdicts into distinct issues. Sorted worst-severity first, then most recently
 *  reported, so the first group is always the one that most needs attention. */
export function groupVerdicts(verdicts: Verdict[]): VerdictGroup[] {
  const groups = new Map<string, VerdictGroup>();
  for (const v of [...verdicts].sort(newestFirst)) {
    const orbit = primaryOrbit(v);
    const family = familyOf(v);
    // A fingerprint is deterministic and stamped by the orbit, so it beats any reading of the
    // title. Verdicts stored before fingerprints existed fall back to the text heuristic.
    // A service account several orbits report is one issue to the reader (orbit-independent key).
    const subject = crossOrbitSubject(v);
    const key = subject
      ? `sa:${subject}`
      : v.fingerprint
        ? `fp:${v.fingerprint}`
        : `${orbit}|${family ? family.id : 'title:' + v.title.trim().toLowerCase()}`;
    const existing = groups.get(key);
    if (existing) {
      existing.members.push(v);
      existing.count += 1;
      if (!existing.orbits.includes(orbit)) existing.orbits.push(orbit);
      if (SEVERITY_RANK[v.severity] > SEVERITY_RANK[existing.severity]) existing.severity = v.severity;
    } else {
      groups.set(key, {
        key,
        latest: v,
        members: [v],
        count: 1,
        severity: v.severity,
        headline: family ? family.label : v.title,
        hasFamily: Boolean(family),
        fingerprinted: Boolean(v.fingerprint) || Boolean(subject),
        orbit,
        orbits: [orbit],
      });
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      (a.latest.issuedAt < b.latest.issuedAt ? 1 : a.latest.issuedAt > b.latest.issuedAt ? -1 : 0),
  );
}
