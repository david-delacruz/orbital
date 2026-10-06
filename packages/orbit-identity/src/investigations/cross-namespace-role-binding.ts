import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { TriageFindingSchema } from '../model-tier/identity-triage-finding-schema.js';
import { parseModelJson } from '@orbital/core';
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
export async function investigateCrossNamespaceRoleBinding(ctx: InvestigationContext): Promise<Verdict | null> {
  const { roleBindings } = await dispatchAndParse<{ roleBindings: RoleBindingSummary[] }>(
    ctx.registry, 'list_role_bindings', { namespace: ctx.namespace },
  );

  // Cost guard: if what was just read is the same as the last input this investigation

  // successfully handled, the model would only reproduce the same answer. Skip it.

  if (ctx.investigationKind && ctx.inputGate?.unchanged(ctx.investigationKind, { roleBindings })) return null;

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt({ roleBindings }) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(parseModelJson(triageText));
  if (!triage.incidentDetected) return null;

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  // Evidence-minimization rule (mirrors orbit-network's own NetworkPolicy/Service precedent):
  // filter down to the one matching RoleBinding, never dump the full namespace-wide list.
  // Keyed off subject.roleBindingName — the real, model-populated field (a real model is never
  // prompted to populate subject.incidentId, which is eval-harness-only; see
  // identity-triage-finding-schema.ts's own doc comment). Eval fixtures create RoleBindings
  // with deterministic, known names the triage model can observe and report back, so this one
  // filter is correct for both production and eval.
  const matchingBindings = triage.subject.roleBindingName
    ? roleBindings.filter((rb) => rb.name === triage.subject.roleBindingName)
    : [];
  if (triage.subject.roleBindingName && matchingBindings.length === 0) {
    // Fail-safe, not fail-closed (mirrors find-subject-pod.ts's own console.warn convention):
    // keep assembling the verdict with empty evidence rather than throwing, but surface the
    // unresolved lookup so an operator can see the evidence-log inconsistency (the verdict
    // narrative can still name a specific RoleBinding while the permanent evidence shows []).
    console.warn(
      `[investigateCrossNamespaceRoleBinding] roleBindingName "${triage.subject.roleBindingName}" ` +
        'did not resolve to any RoleBinding in list_role_bindings\' result; ' +
        'evidence.rawFields.roleBindings will be [].',
    );
  }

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
