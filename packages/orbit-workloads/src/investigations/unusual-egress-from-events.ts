import type { Verdict } from '@orbital/core';
import { appendVerdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { buildVerdictPrompt } from '../prompt/build-verdict-prompt.js';
import { TriageFindingSchema } from '../model-tier/triage-finding-schema.js';
import { findSubjectPod } from './find-subject-pod.js';
import { dispatchAndParse } from './dispatch-and-parse.js';
import type { InvestigationContext } from './types.js';

interface PodSummary {
  name?: string;
  containers?: Array<{ name?: string }>;
  [key: string]: unknown;
}

/**
 * Fixed, hardcoded tool-call NAME sequence — depends only on ctx.namespace, never on
 * tool-output *content* (Provable Property 3). The NUMBER of read_pod_logs calls is
 * data-cardinality-dependent (once per pod list_pods returns, a namespace fact, not
 * adversarial content), not model-chosen or content-dependent. A pod with an empty
 * containers array (defensive-only — real pods always have >=1 container) is skipped
 * rather than calling read_pod_logs with an undefined container.
 *
 * "Unusual egress" detection itself is a crude v1 keyword/pattern heuristic applied by the
 * triage model to the collected log text and events — plan_v1.md's own "from events/logs
 * only in v1" scoping, since no network orbit exists yet to provide a stronger signal. This
 * investigation only fetches and bundles the raw data deterministically.
 */
export async function investigateUnusualEgressFromEvents(ctx: InvestigationContext): Promise<Verdict> {
  // dispatchAndParse() throws a clear, attributable error if any tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data
  // (Fix 1, REM-FIX).
  const pods = await dispatchAndParse<{ pods: PodSummary[] }>(ctx.registry, 'list_pods', { namespace: ctx.namespace });
  const events = await dispatchAndParse(ctx.registry, 'list_events', { namespace: ctx.namespace });

  const logs: Record<string, string> = {};
  for (const pod of pods.pods ?? []) {
    const container = pod.containers?.[0]?.name;
    if (!pod.name || !container) continue;
    const parsed = await dispatchAndParse<{ logs?: string }>(ctx.registry, 'read_pod_logs', {
      name: pod.name,
      namespace: ctx.namespace,
      container,
    });
    logs[pod.name] = parsed.logs ?? '';
  }

  const clusterData = { pods, events, logs };

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt(clusterData) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(JSON.parse(triageText));

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  const evidence = [{
    id: 'E1',
    source: 'Kubernetes pod logs',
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
