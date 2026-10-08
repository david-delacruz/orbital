import * as crypto from 'crypto';
import type { Evidence, RemediationAction, Verdict } from '@orbital/core';
import { appendVerdict, computeFingerprint, type FingerprintAsset } from '@orbital/core';
import { buildVerdictPrompt } from '../prompt/build-verdict-prompt.js';
import { parseModelJson, VerdictNarrativeSchema, VERDICT_MAX_TOKENS } from '@orbital/core';
import type { TriageFinding } from '../model-tier/triage-finding-schema.js';
import type { InvestigationContext } from './types.js';

/**
 * REM-FIX (deferred item): `VRD-${now}` alone (millisecond-resolution ISO timestamp, no random
 * component) is collision-risky if investigations are ever run in parallel — two investigations
 * completing within the same millisecond would produce the same verdict id. Currently safe only
 * because `triggerRun()` fans out investigations sequentially (packages/orchestrator/src/run.ts),
 * but nothing enforces that at this layer. Appends a short random suffix so the id stays unique
 * regardless of call ordering, while keeping the existing `VRD-<timestamp>` prefix intact (not a
 * full ID-scheme redesign — no existing fixture asserts an exact verdict.id, per investigation).
 */
export function generateVerdictId(now: string): string {
  return `VRD-${now}-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * REM-FIX (deferred item): the Verdict-construction logic below (timeline entry shape, the
 * verdictClient narrative-parsing round trip, and the verdict header field assembly) was
 * byte-for-byte duplicated across all 4 investigations (crash-loop-new-image,
 * privileged-pod-appeared, unusual-egress-from-events, service-account-cluster-admin).
 * Deliberately excluded from this helper (kept investigation-specific, per each investigation's
 * own fixed tool-call sequence and evidence source): the cluster-data fetch, the triage call, and
 * `evidence` construction (its `source` string and `rawFields` differ per investigation) —
 * callers build `evidence` themselves and pass it in already-built.
 */
export async function assembleAndAppendVerdict(
  ctx: InvestigationContext,
  triage: TriageFinding,
  now: string,
  evidence: Evidence[],
  affectedAsset: Record<string, unknown>,
  remediationAction?: RemediationAction,
): Promise<Verdict> {
  const timeline = [{
    time: now, orbit: 'Workloads' as const, summary: triage.summary, detail: triage.summary, evidenceRef: 'E1',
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
      orbit: 'Workloads',
      kind: ctx.investigationKind,
      namespace: ctx.namespace,
      asset: asset as FingerprintAsset,
    }),
    ...(remediationAction ? { remediationAction } : {}),
  };

  // Hard rule (orbital/CLAUDE.md): every verdict is appended to the hash-chained evidence
  // log before it is delivered anywhere — appendVerdict() validates against VerdictSchema
  // again internally and throws before any write if invalid (Phase 1's fail-closed contract).
  await appendVerdict(ctx.store, verdict);
  return verdict;
}
