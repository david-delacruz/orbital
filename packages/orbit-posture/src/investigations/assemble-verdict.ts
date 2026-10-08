import * as crypto from 'crypto';
import type { Evidence, Verdict } from '@orbital/core';
import { parseModelJson, VerdictNarrativeSchema, VERDICT_MAX_TOKENS } from '@orbital/core';
import { appendVerdict, computeFingerprint, type FingerprintAsset } from '@orbital/core';
import { buildVerdictPrompt } from '../prompt/build-verdict-prompt.js';
import type { TriageFinding } from '../model-tier/posture-triage-finding-schema.js';
import type { InvestigationContext } from './types.js';

/**
 * `VRD-${now}` alone (millisecond-resolution ISO timestamp, no random component) is
 * collision-risky if investigations are ever run in parallel — appends a short random suffix
 * so the id stays unique regardless of call ordering. Mirrors orbit-identity's/
 * orbit-workloads'/orbit-network's own generateVerdictId (assemble-verdict.ts).
 */
export function generateVerdictId(now: string): string {
  return `VRD-${now}-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Shared Verdict-construction logic (timeline entry shape, the verdictClient narrative-parsing
 * round trip, and the verdict header field assembly) for this orbit's 2 investigations.
 * Deliberately excluded from this helper (kept investigation-specific): the cluster-data
 * fetch, the triage call, and `evidence` construction — callers build `evidence` themselves
 * and pass it in already-built. Mirrors orbit-identity's/orbit-workloads'/orbit-network's own
 * assemble-verdict.ts, with `orbit: 'Posture'`.
 */
export async function assembleAndAppendVerdict(
  ctx: InvestigationContext,
  triage: TriageFinding,
  now: string,
  evidence: Evidence[],
  affectedAsset: Record<string, unknown>,
): Promise<Verdict> {
  const timeline = [{
    time: now, orbit: 'Posture' as const, summary: triage.summary, detail: triage.summary, evidenceRef: 'E1',
  }];

  const verdictResp = await ctx.verdictClient.chat({
    messages: buildVerdictPrompt(triage, evidence, timeline),
    maxTokens: VERDICT_MAX_TOKENS,
  });
  const verdictText = verdictResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const narrative = VerdictNarrativeSchema.parse(parseModelJson(verdictText));

  // The namespace is the one the code investigated (ctx.namespace), never the model's claim: with
  // several watched namespaces a wrong claim would file the finding (and its fingerprint) under another
  // namespace (ADR 0011 D5).
  const asset = { ...affectedAsset, namespace: ctx.namespace };

  const verdict: Verdict = {
    id: generateVerdictId(now),
    severity: narrative.severity,
    confidence: triage.confidence,
    confidenceRationale: narrative.confidenceRationale,
    status: 'Open',
    issuedAt: now,
    title: narrative.title,
    whatHappened: narrative.whatHappened,
    timeline,
    evidence,
    checked: narrative.checked ?? [],
    recommendation: narrative.recommendation,
    affectedAsset: asset,
    investigationTrace: { durationSeconds: 0, costEur: 0, steps: [{ tier: 'SLM', description: 'triage' }, { tier: 'LLM', description: 'verdict authoring' }] },
    relatedVerdicts: [],
    fingerprint: computeFingerprint({
      orbit: 'Posture',
      kind: ctx.investigationKind,
      namespace: ctx.namespace,
      asset: asset as FingerprintAsset,
    }),
  };

  // Hard rule (orbital/CLAUDE.md): every verdict is appended to the hash-chained evidence
  // log before it is delivered anywhere — appendVerdict() validates against VerdictSchema
  // again internally and throws before any write if invalid.
  await appendVerdict(ctx.store, verdict);
  return verdict;
}
