import type { Verdict } from '@orbital/core';
import { appendVerdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { buildVerdictPrompt } from '../prompt/build-verdict-prompt.js';
import { TriageFindingSchema } from '../model-tier/triage-finding-schema.js';
import { findSubjectPod } from './find-subject-pod.js';
import { dispatchAndParse } from './dispatch-and-parse.js';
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
  // dispatchAndParse() throws a clear, attributable error if a tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data
  // (Fix 1, REM-FIX).
  const pods = await dispatchAndParse(ctx.registry, 'list_pods', { namespace: ctx.namespace });
  const events = await dispatchAndParse(ctx.registry, 'list_events', { namespace: ctx.namespace });

  const clusterData = { pods, events } as {
    pods: { pods: Array<{ name?: string; labels?: Record<string, string>; [key: string]: unknown }> };
    events: unknown;
  };

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt(clusterData) });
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

  const verdictResp = await ctx.verdictClient.chat({ messages: buildVerdictPrompt(triage, evidence, timeline) });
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
