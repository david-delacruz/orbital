import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { parseModelJson } from '@orbital/core';
import { TriageFindingSchema } from '../model-tier/triage-finding-schema.js';
import { subjectPodEvidence } from './subject-evidence.js';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import { boundEvents, boundLogs } from './bound-prompt-data.js';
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
export async function investigateUnusualEgressFromEvents(ctx: InvestigationContext): Promise<Verdict | null> {
  // dispatchAndParse() throws a clear, attributable error if any tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data
  // (Fix 1, REM-FIX).
  const pods = await dispatchAndParse<{ pods: PodSummary[] }>(ctx.registry, 'list_pods', { namespace: ctx.namespace });
  const events = await dispatchAndParse(ctx.registry, 'list_events', { namespace: ctx.namespace });

  const logs: Record<string, string> = {};
  for (const pod of pods.pods ?? []) {
    const container = pod.containers?.[0]?.name;
    if (!pod.name || !container) continue;
    // A container that has not started (ImagePullBackOff, ContainerCreating) has no logs and the
    // API answers 400; its reason is useful evidence for the triage model, not a reason to abort.
    try {
      const parsed = await dispatchAndParse<{ logs?: string }>(ctx.registry, 'read_pod_logs', {
        name: pod.name,
        namespace: ctx.namespace,
        container,
      });
      logs[pod.name] = parsed.logs ?? '';
    } catch (err) {
      logs[pod.name] = `[logs unavailable: ${err instanceof Error ? err.message : String(err)}]`;
    }
  }

  // The cluster decides how many events and log lines exist; bound them (with visible markers)
  // before they reach the model or the input-gate fingerprint.
  const clusterData = { pods, events: boundEvents(events), logs: boundLogs(logs) };

  // Cost guard: if what was just read is the same as the last input this investigation

  // successfully handled, the model would only reproduce the same answer. Skip it.

  if (ctx.investigationKind && ctx.inputGate?.unchanged(ctx.investigationKind, clusterData)) return null;

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt(clusterData) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(parseModelJson(triageText));
  if (!triage.incidentDetected) return null;

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  const evidence = [{
    id: 'E1',
    source: 'Kubernetes pod logs',
    timestamp: now,
    rawFields: subjectPodEvidence(clusterData.pods.pods, triage.subject),
    rawEventRef: `k8s://${ctx.namespace}/pods/${triage.subject.pod ?? triage.subject.serviceAccount ?? 'unknown'}`,
  }];

  // Shared Verdict-construction logic (timeline, verdictClient narrative round trip, header
  // fields, appendVerdict) lives in assembleAndAppendVerdict — see its own doc comment
  // (packages/orbit-workloads/src/investigations/assemble-verdict.ts).
  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    pod: triage.subject.pod, namespace: triage.subject.namespace, image: triage.subject.image,
  });
}
