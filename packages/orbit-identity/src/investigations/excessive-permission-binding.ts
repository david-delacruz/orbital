import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { TriageFindingSchema } from '../model-tier/identity-triage-finding-schema.js';
import { findSubjectPod } from './find-subject-pod.js';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import type { InvestigationContext } from './types.js';

interface RoleRule {
  apiGroups: string[];
  resources: string[];
  verbs: string[];
}
interface RoleSummary {
  name?: string;
  namespace?: string;
  labels?: Record<string, string>;
  rules: RoleRule[];
  [key: string]: unknown;
}

/**
 * Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
 * previously-fetched tool output. The actual "is this a wildcard grant" judgment is made by
 * the triage model from the raw list_pods/list_role_bindings/list_cluster_role_bindings/
 * list_roles/list_cluster_roles data (Investigation Semantics, plan lines 240-255); this
 * investigation only fetches and bundles that data deterministically, then resolves the
 * subject pod and the matched Role/ClusterRole object for evidence-minimization purposes
 * (never dumping the full lists into evidence).
 */
export async function investigateExcessivePermissionBinding(ctx: InvestigationContext): Promise<Verdict> {
  // dispatchAndParse() throws a clear, attributable error if any tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data.
  const pods = await dispatchAndParse<{ pods: Array<{ name?: string; labels?: Record<string, string>; [key: string]: unknown }> }>(
    ctx.registry, 'list_pods', { namespace: ctx.namespace },
  );
  const roleBindings = await dispatchAndParse(ctx.registry, 'list_role_bindings', { namespace: ctx.namespace });
  const clusterRoleBindings = await dispatchAndParse(ctx.registry, 'list_cluster_role_bindings', {});
  const roles = await dispatchAndParse<{ roles: RoleSummary[] }>(ctx.registry, 'list_roles', { namespace: ctx.namespace });
  const clusterRoles = await dispatchAndParse<{ clusterRoles: RoleSummary[] }>(ctx.registry, 'list_cluster_roles', {});

  const clusterData = { pods, roleBindings, clusterRoleBindings, roles, clusterRoles };

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt(clusterData) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(JSON.parse(triageText));

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  const subjectPod = findSubjectPod(pods.pods, triage.subject);
  // Combined name-lookup across roles + clusterRoles: a RoleBinding referencing a ClusterRole
  // by roleRef.kind resolves correctly here because the ClusterRole's name only ever appears
  // in the clusterRoles list, not the (namespaced) roles list — no separate kind-branch needed.
  const matchedRole = triage.subject.roleName
    ? [...roles.roles, ...clusterRoles.clusterRoles].find((r) => r.name === triage.subject.roleName)
    : undefined;

  const evidence = [{
    id: 'E1',
    source: 'Kubernetes RBAC bindings and roles',
    timestamp: now,
    // Evidence-minimization rule (same as findSubjectPod's own doc comment): never dump the
    // full pods/roles/bindings lists — only the one resolved pod and the one resolved role.
    rawFields: { pod: subjectPod, matchedRole: matchedRole ?? {} },
    rawEventRef: `k8s://${ctx.namespace}/serviceaccounts/${triage.subject.serviceAccount ?? 'unknown'}`,
  }];

  // Shared Verdict-construction logic (timeline, verdictClient narrative round trip, header
  // fields, appendVerdict) lives in assembleAndAppendVerdict — see its own doc comment.
  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    pod: triage.subject.pod,
    namespace: triage.subject.namespace,
    serviceAccount: triage.subject.serviceAccount,
  });
}
