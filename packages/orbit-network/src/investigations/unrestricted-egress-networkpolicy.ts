import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { TriageFindingSchema } from '../model-tier/network-triage-finding-schema.js';
import { parseModelJson } from '@orbital/core';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import type { InvestigationContext } from './types.js';

interface NetworkPolicyRecord {
  name?: string;
  namespace?: string;
  labels?: Record<string, string>;
  policyTypes?: string[];
  podSelector?: unknown;
  egress?: unknown[];
}

const MAX_EVIDENCE_POLICIES = 50;

/** What the verdict's evidence records about NetworkPolicies. Eval harness (`incidentId` set):
 *  only the labelled policies, as before. Real runs: that filter produced `[]`, so every verdict
 *  about "no egress restriction" was stored with an empty snapshot. Now a finding about one policy
 *  records it; a namespace-wide finding records the policies plus the true counts, so a real zero
 *  ("this namespace has no policies") is distinguishable from "nothing was saved". Only name,
 *  policy types and the number of egress rules are kept, capped at 50. */
function policyEvidence(
  policies: NetworkPolicyRecord[],
  subject: { networkPolicyName?: string; incidentId?: string },
): Record<string, unknown> {
  if (subject.incidentId) {
    return { networkPolicies: policies.filter((p) => p.labels?.['orbital.dev/incident-id'] === subject.incidentId) };
  }
  const picked = subject.networkPolicyName ? policies.filter((p) => p.name === subject.networkPolicyName) : policies;
  return {
    networkPolicies: picked.slice(0, MAX_EVIDENCE_POLICIES).map((p) => ({
      name: p.name,
      policyTypes: p.policyTypes,
      egressRules: p.egress?.length ?? 0,
    })),
    totalPoliciesInNamespace: policies.length,
    egressPoliciesInNamespace: policies.filter((p) => p.policyTypes?.includes('Egress')).length,
  };
}

export async function investigateUnrestrictedEgressNetworkPolicy(ctx: InvestigationContext): Promise<Verdict | null> {
  // Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
  // previously-fetched tool output (P4: Both investigations' fixed tool-call sequence
  // depends only on ctx.namespace, never on any previously-fetched tool output).
  // dispatchAndParse() throws a clear, attributable error if the tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data.
  const { networkPolicies } = await dispatchAndParse<{ networkPolicies: NetworkPolicyRecord[] }>(
    ctx.registry,
    'list_network_policies',
    { namespace: ctx.namespace },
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
    rawFields: policyEvidence(networkPolicies, triage.subject),
    rawEventRef: `k8s://${ctx.namespace}/networkpolicies/${triage.subject.networkPolicyName ?? 'namespace-wide'}`,
  }];

  // Shared Verdict-construction logic (timeline, verdictClient narrative round trip, header
  // fields, appendVerdict) lives in assembleAndAppendVerdict — see its own doc comment
  // (packages/orbit-network/src/investigations/assemble-verdict.ts).
  return assembleAndAppendVerdict(ctx, triage, now, evidence, { namespace: triage.subject.namespace });
}
