import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { TriageFindingSchema } from '../model-tier/identity-triage-finding-schema.js';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import type { InvestigationContext } from './types.js';

interface RoleBindingSummary {
  name?: string;
  namespace?: string;
  labels?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Fixed, hardcoded tool-call sequence — calls only list_role_bindings(ctx.namespace); no
 * pod-correlation tool exists for this investigation (Investigation Semantics, plan lines
 * 256-262). The actual "is this subject cross-namespace" judgment is made by the triage
 * model from the raw RoleBinding data; this investigation only fetches that data, resolves
 * the matching RoleBinding(s) for evidence-minimization purposes (via the
 * orbital.dev/incident-id label — the eval-harness-only correlation key, never populated by
 * a real model), and assembles the verdict.
 */
export async function investigateCrossNamespaceRoleBinding(ctx: InvestigationContext): Promise<Verdict> {
  const { roleBindings } = await dispatchAndParse<{ roleBindings: RoleBindingSummary[] }>(
    ctx.registry, 'list_role_bindings', { namespace: ctx.namespace },
  );

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt({ roleBindings }) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(JSON.parse(triageText));

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  // Evidence-minimization rule (mirrors orbit-network's own NetworkPolicy/Service precedent):
  // filter down to the one matching RoleBinding, never dump the full namespace-wide list.
  const matchingBindings = triage.subject.incidentId
    ? roleBindings.filter((rb) => rb.labels?.['orbital.dev/incident-id'] === triage.subject.incidentId)
    : [];

  const evidence = [{
    id: 'E1',
    source: 'Kubernetes RBAC bindings',
    timestamp: now,
    rawFields: { roleBindings: matchingBindings },
    rawEventRef: `k8s://${ctx.namespace}/rolebindings/${triage.subject.roleBindingName ?? 'unknown'}`,
  }];

  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    namespace: triage.subject.namespace,
    owner: triage.subject.roleBindingName,
  });
}
