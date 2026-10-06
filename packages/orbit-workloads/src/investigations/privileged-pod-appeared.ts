import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { parseModelJson } from '@orbital/core';
import { TriageFindingSchema } from '../model-tier/triage-finding-schema.js';
import { subjectPodEvidence } from './subject-evidence.js';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import type { InvestigationContext } from './types.js';

/**
 * Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
 * previously-fetched tool output (see this plan's Durable Decisions / Provable Property 3).
 * Real detection ("does any pod carry podSecurityContext.privileged === true, or any
 * containers[].securityContext.privileged === true") is performed by the triage model from
 * the raw list_pods/list_events data — this investigation fetches and bundles that data
 * deterministically, exactly like investigateCrashLoopNewImage (P2.8's canonical pattern).
 */
export async function investigatePrivilegedPodAppeared(ctx: InvestigationContext): Promise<Verdict | null> {
  // dispatchAndParse() throws a clear, attributable error if a tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data
  // (Fix 1, REM-FIX).
  const pods = await dispatchAndParse(ctx.registry, 'list_pods', { namespace: ctx.namespace });
  const events = await dispatchAndParse(ctx.registry, 'list_events', { namespace: ctx.namespace });

  const clusterData = { pods, events } as {
    pods: { pods: Array<{ name?: string; labels?: Record<string, string>; [key: string]: unknown }> };
    events: unknown;
  };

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
    source: 'Kubernetes pod status',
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
