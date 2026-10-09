import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { TriageFindingSchema } from '../model-tier/posture-triage-finding-schema.js';
import { serviceAccountIsElsewhere, chatForJson } from '@orbital/core';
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
 * Resolves the Role or ClusterRole named by `subject.roleName`. A namespaced Role and a
 * cluster-scoped ClusterRole are distinct Kubernetes API resources that can legally share the
 * same string name, so a combined-array scan (roles before clusterRoles) can silently resolve
 * to the WRONG object when a name collision exists — this branches on `subject.roleKind`
 * (reported by the triage model from the raw `roleRef.kind` it was shown) whenever present,
 * falling back to a combined-list scan only when the model didn't report it (e.g. an older
 * response shape, or genuine model omission).
 *
 * Own copy per the RBAC-isolation/no-cross-orbit-import Durable Decision — duplicated from
 * packages/orbit-identity/src/investigations/excessive-permission-binding.ts's own
 * resolveMatchedRole helper, not imported.
 *
 * When `roleName` is set but resolves to nothing, logs a warning (mirrors find-subject-pod.ts's
 * own console.warn convention) instead of silently returning `undefined` — the caller still
 * falls back to `{}` in evidence, but the unresolved lookup is now visible to an operator
 * rather than producing a silent evidence-log inconsistency (a verdict narrative naming a
 * specific role while the permanent evidence shows `{}`).
 *
 * When `roleKind` is ABSENT and `roleName` resolves to a genuine name collision (a Role AND a
 * ClusterRole both matching), the combined-scan fallback still defaults to the Role (roles
 * ordered first, matching the pre-existing behavior), but now also logs a warning — the model
 * not reporting `roleKind` doesn't make the collision safe to resolve silently, it just moves
 * the ambiguity from "resolved wrong" to "resolved via an unannounced default that may be wrong."
 */
function resolveMatchedRole(
  subject: { roleName?: string; roleKind?: 'Role' | 'ClusterRole' },
  roles: RoleSummary[],
  clusterRoles: RoleSummary[],
): RoleSummary | undefined {
  if (!subject.roleName) return undefined;

  let match: RoleSummary | undefined;
  if (subject.roleKind === 'ClusterRole') {
    match = clusterRoles.find((r) => r.name === subject.roleName);
  } else if (subject.roleKind === 'Role') {
    match = roles.find((r) => r.name === subject.roleName);
  } else {
    const roleMatch = roles.find((r) => r.name === subject.roleName);
    const clusterRoleMatch = clusterRoles.find((r) => r.name === subject.roleName);
    if (roleMatch && clusterRoleMatch) {
      console.warn(
        `[investigateOrphanedPowerfulServiceAccount] roleName "${subject.roleName}" matches ` +
          'both a Role and a ClusterRole, and roleKind was not reported by the triage model; ' +
          'the ambiguity cannot be resolved from the model response alone. Defaulting to the ' +
          'Role (evidence.rawFields.matchedRole) — this may be wrong.',
      );
    }
    match = roleMatch ?? clusterRoleMatch;
  }

  if (!match) {
    console.warn(
      `[investigateOrphanedPowerfulServiceAccount] roleName "${subject.roleName}"` +
        `${subject.roleKind ? ` (roleKind: ${subject.roleKind})` : ''} did not resolve to any ` +
        'Role or ClusterRole; evidence.rawFields.matchedRole will be {}.',
    );
  }
  return match;
}

/**
 * Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
 * previously-fetched tool output. Deliberately drops list_cluster_role_bindings (a documented,
 * crude-heuristic scope limitation: only detects grants via namespaced RoleBindings, not
 * cluster-scoped ClusterRoleBindings — see this plan's Durable Decision 2), which is also what
 * keeps this investigation's clusterData key set structurally distinguishable from
 * orbit-identity's excessive-permission-binding.
 *
 * The actual "is this a wildcard grant with zero referencing pods" judgment is made by the
 * triage model from the raw list_pods/list_role_bindings/list_roles/list_cluster_roles data;
 * this investigation only fetches and bundles that data deterministically, then resolves the
 * matched Role/ClusterRole object and the referencing pod count for evidence-minimization
 * purposes (never dumping the full lists into evidence).
 */
export async function investigateOrphanedPowerfulServiceAccount(ctx: InvestigationContext): Promise<Verdict | null> {
  // dispatchAndParse() throws a clear, attributable error if any tool call fails, instead of
  // letting a failed call's {error:'k8s-api-error',...} shape flow through as real data.
  const pods = await dispatchAndParse<{ pods: Array<{ name?: string; serviceAccountName?: string; [key: string]: unknown }> }>(
    ctx.registry, 'list_pods', { namespace: ctx.namespace },
  );
  const roleBindings = await dispatchAndParse(ctx.registry, 'list_role_bindings', { namespace: ctx.namespace });
  const roles = await dispatchAndParse<{ roles: RoleSummary[] }>(ctx.registry, 'list_roles', { namespace: ctx.namespace });
  const clusterRoles = await dispatchAndParse<{ clusterRoles: RoleSummary[] }>(ctx.registry, 'list_cluster_roles', {});

  const clusterData = { pods, roleBindings, roles, clusterRoles };

  // Cost guard: if what was just read is the same as the last input this investigation

  // successfully handled, the model would only reproduce the same answer. Skip it.

  if (ctx.investigationKind && ctx.inputGate?.unchanged(ctx.investigationKind, clusterData)) return null;

  const triage = await chatForJson(ctx.triageClient, TriageFindingSchema, { messages: buildTriagePrompt(clusterData) });
  if (!triage.incidentDetected) return null;
  // A cluster-wide binding is read in every namespace; only the service account's own namespace reports it.
  if (serviceAccountIsElsewhere(triage.subject, ctx.namespace)) return null;

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  const matchedRole = resolveMatchedRole(triage.subject, roles.roles, clusterRoles.clusterRoles);
  // Guarded explicitly: p.serviceAccountName is undefined for a pod using the implicit
  // "default" ServiceAccount (a very common case), and triage.subject.serviceAccount is
  // optional in the schema (e.g. an incidentDetected: false response). Without this guard,
  // undefined === undefined would silently miscount every default-SA pod in the namespace as
  // "referencing" a subject that was never actually identified, corrupting
  // evidence.rawFields.referencingPodCount in the permanent hash-chained evidence log.
  const referencingPodCount = triage.subject.serviceAccount
    ? pods.pods.filter((p) => p.serviceAccountName === triage.subject.serviceAccount).length
    : 0;

  const evidence = [{
    id: 'E1',
    source: 'Kubernetes RBAC bindings and roles',
    timestamp: now,
    // Evidence-minimization rule (same as excessive-permission-binding's own doc comment):
    // never dump the full pods/roles/bindings lists — only the one resolved role and a
    // computed referencing-pod count.
    rawFields: { matchedRole: matchedRole ?? {}, referencingPodCount },
    rawEventRef: `k8s://${ctx.namespace}/serviceaccounts/${triage.subject.serviceAccount ?? 'unknown'}`,
  }];

  // Shared Verdict-construction logic (timeline, verdictClient narrative round trip, header
  // fields, appendVerdict) lives in assembleAndAppendVerdict — see its own doc comment.
  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    namespace: triage.subject.namespace,
    serviceAccount: triage.subject.serviceAccount,
  });
}
