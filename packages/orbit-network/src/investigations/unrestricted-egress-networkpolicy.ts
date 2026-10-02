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

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt({ networkPolicies }) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(parseModelJson(triageText));
  if (!triage.incidentDetected) return null;

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  // Filtered to policies whose labels contain orbital.dev/incident-id === triage.subject.
  // incidentId, else [] — never dump the full namespace list into the evidence log (same
  // evidence-minimization rule as orbit-workloads' findSubjectPod() doc comment).
  const matchingPolicies = triage.subject.incidentId
    ? networkPolicies.filter((p) => p.labels?.['orbital.dev/incident-id'] === triage.subject.incidentId)
    : [];
  const evidence = [{
    id: 'E1',
    source: 'Kubernetes NetworkPolicy list',
    timestamp: now,
    rawFields: { networkPolicies: matchingPolicies },
    rawEventRef: `k8s://${ctx.namespace}/networkpolicies/${triage.subject.networkPolicyName ?? 'namespace-wide'}`,
  }];

  // Shared Verdict-construction logic (timeline, verdictClient narrative round trip, header
  // fields, appendVerdict) lives in assembleAndAppendVerdict — see its own doc comment
  // (packages/orbit-network/src/investigations/assemble-verdict.ts).
  return assembleAndAppendVerdict(ctx, triage, now, evidence, { namespace: triage.subject.namespace });
}
