import { describe, it, expect } from 'vitest';
import { ToolRegistry } from './registry.js';

/**
 * Contract test: an empty ToolRegistry must never expose a write-verb tool
 * name. This is the RBAC read-only contract Phase 2's real tool handlers
 * must keep passing once they're registered — see CLAUDE.md "Agents are
 * read-only" and plan_v1.md Phase 0 task P0.5.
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
] as const;

describe('ToolRegistry write-verb denylist contract', () => {
  it('exposes no tool name containing a denylisted write verb', () => {
    const registry = new ToolRegistry([]);

    const names = registry.toSpecs().map((s) => s.name);
    const violations = names.filter((name) =>
      WRITE_VERB_DENYLIST.some((verb) => name.toLowerCase().includes(verb)),
    );

    expect(violations).toEqual([]);
  });
});
