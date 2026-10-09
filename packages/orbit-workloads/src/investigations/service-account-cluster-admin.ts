import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { serviceAccountIsElsewhere, chatForJson } from '@orbital/core';
import { TriageFindingSchema } from '../model-tier/triage-finding-schema.js';
import { subjectPodEvidence } from './subject-evidence.js';
import { findOffendingBinding } from './find-offending-binding.js';
import type { RoleBindingSummary, ClusterRoleBindingSummary } from './find-offending-binding.js';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import type { InvestigationContext } from './types.js';

/**
 * Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
 * previously-fetched tool output (see this plan's Durable Decisions / Provable Property 3).
 * Real detection ("does a ClusterRoleBinding — or a namespaced RoleBinding referencing a
 * ClusterRole — with roleRef.name === 'cluster-admin' include a ServiceAccount subject
 * actually used by a pod in ctx.namespace, with that subject's own namespace matching
 * ctx.namespace") is performed by the triage model from the raw list_pods/list_role_bindings/
 * list_cluster_role_bindings data — a binding whose subject namespace differs from
 * ctx.namespace must NOT be reported as a finding (Edge-case catalog). This investigation only
 * fetches and bundles that data deterministically, exactly like investigateCrashLoopNewImage
 * (P2.8's canonical pattern).
 */
export async function investigateServiceAccountClusterAdmin(ctx: InvestigationContext): Promise<Verdict | null> {
  // dispatchAndParse() throws a clear, attributable error if any tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data
  // (Fix 1, REM-FIX).
  const pods = await dispatchAndParse(ctx.registry, 'list_pods', { namespace: ctx.namespace });
  const roleBindings = await dispatchAndParse(ctx.registry, 'list_role_bindings', { namespace: ctx.namespace });
  const clusterRoleBindings = await dispatchAndParse(ctx.registry, 'list_cluster_role_bindings', {});

  const clusterData = { pods, roleBindings, clusterRoleBindings } as {
    pods: { pods: Array<{ name?: string; labels?: Record<string, string>; [key: string]: unknown }> };
    roleBindings: { roleBindings: RoleBindingSummary[] };
    clusterRoleBindings: { clusterRoleBindings: ClusterRoleBindingSummary[] };
  };

  // Cost guard: if what was just read is the same as the last input this investigation

  // successfully handled, the model would only reproduce the same answer. Skip it.

  if (ctx.investigationKind && ctx.inputGate?.unchanged(ctx.investigationKind, clusterData)) return null;

  const triage = await chatForJson(ctx.triageClient, TriageFindingSchema, { messages: buildTriagePrompt(clusterData) });
  if (!triage.incidentDetected) return null;
  // A cluster-wide binding is read in every namespace; only the service account's own namespace reports it.
  if (serviceAccountIsElsewhere(triage.subject, ctx.namespace)) return null;

  // Deterministic code re-derives the offending binding from the SAME raw roleBindings/
  // clusterRoleBindings tool data already fetched above — never from LLM free text (this
  // plan's Phase 3 objective). Fail-closed: 0 or 2+ matches -> undefined, no
  // RemediationAction attached (see find-offending-binding.ts's own doc comment).
  const remediationAction = findOffendingBinding(
    clusterData.roleBindings.roleBindings,
    clusterData.clusterRoleBindings.clusterRoleBindings,
    { serviceAccount: triage.subject.serviceAccount, namespace: triage.subject.namespace },
  );

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  const evidence = [{
    id: 'E1',
    source: 'Kubernetes RBAC bindings',
    timestamp: now,
    rawFields: subjectPodEvidence(clusterData.pods.pods, triage.subject),
    rawEventRef: `k8s://${ctx.namespace}/pods/${triage.subject.pod ?? triage.subject.serviceAccount ?? 'unknown'}`,
  }];

  // Shared Verdict-construction logic (timeline, verdictClient narrative round trip, header
  // fields, appendVerdict) lives in assembleAndAppendVerdict — see its own doc comment
  // (packages/orbit-workloads/src/investigations/assemble-verdict.ts).
  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    pod: triage.subject.pod,
    namespace: triage.subject.namespace,
    serviceAccount: triage.subject.serviceAccount,
  }, remediationAction);
}
