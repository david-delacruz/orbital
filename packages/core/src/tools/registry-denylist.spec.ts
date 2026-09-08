import { describe, it, expect } from 'vitest';
import { ToolRegistry } from './registry.js';
import { WRITE_VERB_DENYLIST, containsWriteVerb } from './denylist.js';

/**
 * Contract test: an empty ToolRegistry must never expose a write-verb tool
 * name. This is the RBAC read-only contract Phase 2's real tool handlers
 * must keep passing once they're registered — see CLAUDE.md "Agents are
 * read-only" and plan_v1.md Phase 0 task P0.5.
 *
 * The denylist and its word-boundary-aware matcher live in production code
 * (`./denylist.ts`, re-exported from `packages/core/src/index.ts`) so a
 * future Phase 2 package can `import { WRITE_VERB_DENYLIST, containsWriteVerb }
 * from '@orbital/core'` and reuse the same contract instead of retyping it.
 */

describe('ToolRegistry write-verb denylist contract', () => {
  it('exposes no tool name containing a denylisted write verb', () => {
    const registry = new ToolRegistry([]);

    const names = registry.toSpecs().map((s) => s.name);
    const violations = names.filter((name) => containsWriteVerb(name));

    expect(violations).toEqual([]);
  });
});

describe('containsWriteVerb word-boundary matching', () => {
  it('does NOT flag a domain noun that merely contains a verb as a substring', () => {
    // 'bindings' contains 'bind' as a raw substring, but is a legitimate READ
    // tool Phase 2 needs (plan_v1.md Phase 2: list RBAC bindings touching a
    // namespace). Word-segment matching must not false-positive here.
    expect(containsWriteVerb('list_rbac_bindings')).toBe(false);
  });

  it('does NOT flag get_role_bindings', () => {
    expect(containsWriteVerb('get_role_bindings')).toBe(false);
  });

  it('flags a genuine write-verb tool name using "bind" as its own word segment', () => {
    expect(containsWriteVerb('bind_role_to_subject')).toBe(true);
  });

  it('flags scale_deployment (newly-added K8s mutating verb)', () => {
    expect(containsWriteVerb('scale_deployment')).toBe(true);
  });

  it('flags evict_pod (newly-added K8s mutating verb)', () => {
    expect(containsWriteVerb('evict_pod')).toBe(true);
  });

  it('flags cordon_node (newly-added K8s mutating verb)', () => {
    expect(containsWriteVerb('cordon_node')).toBe(true);
  });

  it('does not flag a plain read tool name', () => {
    expect(containsWriteVerb('get_pod_logs')).toBe(false);
  });

  it('flags camelCase tool names using standard (non-acronym) camelCase boundaries', () => {
    // General camelCase coverage: toWordSegments' docstring claims camelCase
    // support (`bindRoleToSubject` -> ['bind', 'role', 'to', 'subject']), but
    // no prior test exercised a plain (non-acronym) camelCase split.
    expect(containsWriteVerb('bindRoleToSubject')).toBe(true);
    expect(containsWriteVerb('scaleDeployment')).toBe(true);
    expect(containsWriteVerb('getPodLogs')).toBe(false);
  });

  it('flags an acronym-boundary write verb: auditCRDPatch (CRD acronym then Patch)', () => {
    // Acronym-boundary false negative: the camelCase splitter only inserted
    // a boundary on lower->upper transitions, so 'CRDPatch' fused into one
    // segment ('crdpatch') that matched nothing. An acronym->word boundary
    // rule is required before the existing lower->upper rule.
    expect(containsWriteVerb('auditCRDPatch')).toBe(true);
  });

  it('flags an acronym-boundary write verb: syncRBACBind (RBAC acronym then Bind)', () => {
    expect(containsWriteVerb('syncRBACBind')).toBe(true);
  });

  it('flags an acronym-boundary write verb: watchPVCEvict (PVC acronym then Evict)', () => {
    expect(containsWriteVerb('watchPVCEvict')).toBe(true);
  });

  it('still does NOT flag listCRDBindings after the acronym-boundary fix (Bindings is a plural noun, not the verb "bind")', () => {
    // Regression guard: the acronym rule must split 'CRDBindings' into
    // ['crd', 'bindings'], not ['crd', 'bind', 'ings'] or similar — 'bindings'
    // must remain a single segment that does not equal the verb 'bind'.
    expect(containsWriteVerb('listCRDBindings')).toBe(false);
  });

  it('flags port_forward_pod (snake_case multi-word split of portforward)', () => {
    // portforward multi-word gap: the denylist stores 'portforward' as one
    // fused token, but toWordSegments splits multi-word tool names on
    // separators/camelCase, so realistic tool names like port_forward_pod
    // split into ['port', 'forward', 'pod'] and neither segment alone
    // matched the fused 'portforward' entry.
    expect(containsWriteVerb('port_forward_pod')).toBe(true);
  });

  it('flags portForwardPod (camelCase multi-word split of portforward)', () => {
    expect(containsWriteVerb('portForwardPod')).toBe(true);
  });

  it('flags port-forward-pod (kebab-case multi-word split of portforward)', () => {
    expect(containsWriteVerb('port-forward-pod')).toBe(true);
  });
});

describe('WRITE_VERB_DENYLIST coverage', () => {
  it('includes the original generic write verbs plus the K8s-specific mutating verbs', () => {
    expect(WRITE_VERB_DENYLIST).toEqual([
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
    ]);
  });
});
