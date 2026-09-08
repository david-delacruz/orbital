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
