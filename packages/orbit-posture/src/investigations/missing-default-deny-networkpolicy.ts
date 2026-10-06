import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { TriageFindingSchema } from '../model-tier/posture-triage-finding-schema.js';
import { parseModelJson } from '@orbital/core';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import type { InvestigationContext } from './types.js';

/**
 * Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
 * previously-fetched tool output. The actual "is there no NetworkPolicy at all" judgment is
 * made by the triage model from the raw list_network_policies data; this investigation only
 * fetches and bundles that data deterministically.
 *
 * Matches the design's literal "zero objects" framing, not "no default-deny among existing
 * ones" — a namespace with ANY NetworkPolicy object (of any kind) is out of this
 * investigation's scope, even if none of them is actually a default-deny policy.
 *
 * evidence[0].rawFields.networkPolicies is always [] by construction (P5) — there is nothing
 * more specific to attach when the finding is precisely "zero objects exist".
 */
export async function investigateMissingDefaultDenyNetworkPolicy(ctx: InvestigationContext): Promise<Verdict | null> {
  // dispatchAndParse() throws a clear, attributable error if any tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data.
  const { networkPolicies } = await dispatchAndParse<{ networkPolicies: unknown[] }>(
    ctx.registry, 'list_network_policies', { namespace: ctx.namespace },
  );

  // Cost guard: if what was just read is the same as the last input this investigation

  // successfully handled, the model would only reproduce the same answer. Skip it.

  if (ctx.investigationKind && ctx.inputGate?.unchanged(ctx.investigationKind, { networkPolicies })) return null;

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt({ networkPolicies }) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(parseModelJson(triageText));
  if (!triage.incidentDetected) return null;

  const now = (ctx.now ?? (() => new Date().toISOString()))();

  const evidence = [{
    id: 'E1',
    source: 'Kubernetes NetworkPolicy list',
    timestamp: now,
    rawFields: { networkPolicies: [] },
    rawEventRef: `k8s://${ctx.namespace}/networkpolicies`,
  }];

  // Shared Verdict-construction logic (timeline, verdictClient narrative round trip, header
  // fields, appendVerdict) lives in assembleAndAppendVerdict — see its own doc comment.
  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    namespace: triage.subject.namespace,
  });
}
