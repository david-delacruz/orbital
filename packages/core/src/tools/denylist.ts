/**
 * The RBAC read-only write-verb denylist. Orbital agents are read-only end to
 * end (see CLAUDE.md "Agents are read-only"); this list — and the
 * word-boundary-aware matcher below — is the shared contract that
 * `registry-denylist.spec.ts` (Phase 0) and Phase 2's real K8s read tools
 * must both keep passing. Lives in production code (not a `.spec.ts` file)
 * and is re-exported from `packages/core/src/index.ts` so a future package
 * can `import { WRITE_VERB_DENYLIST, containsWriteVerb } from '@orbital/core'`
 * instead of retyping the contract.
 */
export const WRITE_VERB_DENYLIST = [
  'create',
  'update',
  'patch',
  'delete',
  'exec',
  'attach',
  'portforward',
  'escalate',
  'bind',
  'impersonate',
  // 'forward' complements 'portforward' below: real tool names split
  // 'portforward' into ['port', 'forward', ...] on separators/camelCase
  // (e.g. `port_forward_pod`, `portForwardPod`), so neither the fused
  // 'portforward' token nor either half alone would be flagged without this
  // entry. 'portforward' is kept for a hypothetical fused single-token name.
  'forward',
  'apply',
  'scale',
  'cordon',
  'drain',
  'evict',
  'expose',
  'replace',
  'rollout',
  'taint',
  'label',
  'annotate',
] as const;

export type WriteVerb = (typeof WRITE_VERB_DENYLIST)[number];

/**
 * Splits a tool name into lowercase word segments, treating `_`, `-`, and
 * camelCase capital-letter boundaries as separators. e.g.
 * `list_rbac_bindings` -> ['list', 'rbac', 'bindings'],
 * `bindRoleToSubject` -> ['bind', 'role', 'to', 'subject'].
 *
 * Acronym runs (e.g. `CRD`, `RBAC`, `PVC`) are also split from the
 * capitalized word that follows them: the acronym->word boundary rule runs
 * BEFORE the plain lower->upper rule so `auditCRDPatch` splits as
 * `['audit', 'crd', 'patch']`, not a single fused `['auditcrdpatch']`-style
 * segment. A trailing plural/compound like `CRDBindings` still splits as a
 * single `['crd', 'bindings']` segment (not `['crd', 'bind', 'ings']`),
 * since the rule only inserts a boundary right before the last capital of
 * an acronym run, not inside the following word.
 */
function toWordSegments(name: string): string[] {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_-]+/)
    .filter(Boolean);
}

/**
 * True if `name` contains a `WRITE_VERB_DENYLIST` entry as a whole word
 * segment (snake_case/camelCase-aware), not merely as a raw substring.
 *
 * This is the word-boundary fix for the substring-matching false positive
 * where `'bind'` matched inside `'bindings'`: `list_rbac_bindings`'s segment
 * is `bindings`, not `bind`, so it is correctly NOT flagged — while
 * `bind_role_to_subject`'s segment `bind` IS an exact match and correctly IS
 * flagged.
 */
export function containsWriteVerb(name: string): boolean {
  const segments = toWordSegments(name);
  return WRITE_VERB_DENYLIST.some((verb) => segments.includes(verb));
}
