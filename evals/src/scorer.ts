import type { AffectedAsset, Verdict } from '@orbital/core';
import type { InvestigationKind } from '@orbital/orbit-workloads';
import type { NetworkInvestigationKind } from '@orbital/orbit-network';
import type { IdentityInvestigationKind } from '@orbital/orbit-identity';
import type { PostureInvestigationKind } from '@orbital/orbit-posture';

export interface IncidentFixture {
  incidentId: string;
  investigationKind: InvestigationKind | NetworkInvestigationKind | IdentityInvestigationKind | PostureInvestigationKind;
  /** Every defined field must appear as a case-insensitive substring of the verdict's
   *  matching affectedAsset field. */
  expectedSubjectMatch: Partial<Record<keyof AffectedAsset, string>>;
  /** Every keyword must appear (case-insensitive) in verdict.whatHappened. */
  expectedWhatHappenedKeywords: string[];
  /** At least one evidence[].source must contain each keyword (case-insensitive). */
  expectedEvidenceSourceKeywords: string[];
}

export interface ScoredIncident {
  incidentId: string;
  matched: boolean;
  reasons: string[];
}

function containsCI(haystack: string | undefined, needle: string): boolean {
  return (haystack ?? '').toLowerCase().includes(needle.toLowerCase());
}

export function scoreVerdict(verdict: Verdict, fixture: IncidentFixture): ScoredIncident {
  const reasons: string[] = [];

  for (const [field, expected] of Object.entries(fixture.expectedSubjectMatch)) {
    const actual = verdict.affectedAsset[field as keyof AffectedAsset] as string | undefined;
    if (!containsCI(actual, expected as string)) {
      reasons.push(`affectedAsset.${field} did not contain "${expected}" (got "${actual}")`);
    }
  }

  for (const kw of fixture.expectedWhatHappenedKeywords) {
    if (!containsCI(verdict.whatHappened, kw)) {
      reasons.push(`whatHappened did not contain "${kw}"`);
    }
  }

  for (const kw of fixture.expectedEvidenceSourceKeywords) {
    const found = verdict.evidence.some((e) => containsCI(e.source, kw) || containsCI(e.rawEventRef, kw));
    if (!found) reasons.push(`no evidence source/rawEventRef contained "${kw}"`);
  }

  return { incidentId: fixture.incidentId, matched: reasons.length === 0, reasons };
}

export function computeRecall(scored: ScoredIncident[]): number {
  if (scored.length === 0) return 0;
  return scored.filter((s) => s.matched).length / scored.length;
}
