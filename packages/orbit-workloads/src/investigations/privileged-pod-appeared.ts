import type { Verdict } from '@orbital/core';
import { appendVerdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { buildVerdictPrompt } from '../prompt/build-verdict-prompt.js';
import { TriageFindingSchema } from '../model-tier/triage-finding-schema.js';
import { findSubjectPod } from './find-subject-pod.js';
import type { InvestigationContext } from './types.js';

/**
 * Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
 * previously-fetched tool output (see this plan's Durable Decisions / Provable Property 3).
 * Real detection ("does any pod carry podSecurityContext.privileged === true, or any
 * containers[].securityContext.privileged === true") is performed by the triage model from
 * the raw list_pods/list_events data — this investigation fetches and bundles that data
 * deterministically, exactly like investigateCrashLoopNewImage (P2.8's canonical pattern).
 */
export async function investigatePrivilegedPodAppeared(ctx: InvestigationContext): Promise<Verdict> {
  const podsRaw = await ctx.registry.dispatch('list_pods', { namespace: ctx.namespace });
  const eventsRaw = await ctx.registry.dispatch('list_events', { namespace: ctx.namespace });

  const clusterData = { pods: JSON.parse(podsRaw), events: JSON.parse(eventsRaw) };

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt(clusterData) as any });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(JSON.parse(triageText));

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  const evidence = [{
    id: 'E1',
    source: 'Kubernetes pod status',
    timestamp: now,
    rawFields: findSubjectPod(clusterData.pods.pods, triage.subject),
    rawEventRef: `k8s://${ctx.namespace}/pods/${triage.subject.pod ?? triage.subject.serviceAccount ?? 'unknown'}`,
  }];
  const timeline = [{ time: now, orbit: 'Workloads' as const, summary: triage.summary, detail: triage.summary, evidenceRef: 'E1' }];

  const verdictResp = await ctx.verdictClient.chat({ messages: buildVerdictPrompt(triage, evidence, timeline) as any });
  const verdictText = verdictResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const narrative = JSON.parse(verdictText);

  const verdict: Verdict = {
    id: `VRD-${now}`,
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
    affectedAsset: { pod: triage.subject.pod, namespace: triage.subject.namespace, image: triage.subject.image },
    investigationTrace: { durationSeconds: 0, costEur: 0, steps: [{ tier: 'SLM', description: 'triage' }, { tier: 'LLM', description: 'verdict authoring' }] },
    relatedVerdicts: [],
  };

  await appendVerdict(ctx.store, verdict);
  return verdict;
}
