import type { Verdict } from '@orbital/core';
import { appendVerdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { buildVerdictPrompt } from '../prompt/build-verdict-prompt.js';
import { TriageFindingSchema } from '../model-tier/triage-finding-schema.js';
import { findSubjectPod } from './find-subject-pod.js';
import type { InvestigationContext } from './types.js';

export async function investigateCrashLoopNewImage(ctx: InvestigationContext): Promise<Verdict> {
  // Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
  // previously-fetched tool output (see this plan's Durable Decisions / Provable Property 3).
  const podsRaw = await ctx.registry.dispatch('list_pods', { namespace: ctx.namespace });
  const deploymentsRaw = await ctx.registry.dispatch('list_deployments', { namespace: ctx.namespace });
  const eventsRaw = await ctx.registry.dispatch('list_events', { namespace: ctx.namespace });

  const clusterData = { pods: JSON.parse(podsRaw), deployments: JSON.parse(deploymentsRaw), events: JSON.parse(eventsRaw) };

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt(clusterData) as any });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(JSON.parse(triageText));

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  // Filtered to the single subject pod, never the full namespace pod list — see this plan's
  // Fresh Review Resolution (second BLOCKING finding): dumping every pod in the shared
  // orbital-evals namespace's list_pods response would leak all 4 planted incidents' pod
  // names into this verdict's evidence, and from there into buildVerdictPrompt's serialized
  // content that byo-verdict-stub.ts's routing reads. findSubjectPod() itself resolves via
  // the real orbital.dev/incident-id pod label (triage.subject.incidentId), not by pod name —
  // see Fresh Review Resolution (THIRD BLOCKING finding): this incident's real pod has a
  // ReplicaSet-generated name a static stub response can never predict in advance.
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

  // Hard rule (orbital/CLAUDE.md): every verdict is appended to the hash-chained evidence
  // log before it is delivered anywhere — appendVerdict() validates against VerdictSchema
  // again internally and throws before any write if invalid (Phase 1's fail-closed contract).
  await appendVerdict(ctx.store, verdict);
  return verdict;
}
