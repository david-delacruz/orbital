// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/tools/registry.spec.ts
import { describe, it, expect } from 'vitest';
import { ToolRegistry } from './registry.js';
import type { ToolHandler } from './registry.js';

const makeHandler = (name: string): ToolHandler => ({
  name,
  description: `handler ${name}`,
  async execute() { return `result:${name}`; },
});

describe('ToolRegistry.add()', () => {
  it('adds a handler that dispatch() can find', async () => {
    const reg = new ToolRegistry([makeHandler('tool_a')]);
    reg.add(makeHandler('tool_b'));
    expect(await reg.dispatch('tool_b', {})).toBe('result:tool_b');
  });

  it('overwrites an existing handler', async () => {
    const reg = new ToolRegistry([makeHandler('tool_a')]);
    reg.add({ name: 'tool_a', description: 'v2', async execute() { return 'v2'; } });
    expect(await reg.dispatch('tool_a', {})).toBe('v2');
  });

  it('added handler appears in toSpecs()', () => {
    const reg = new ToolRegistry();
    reg.add(makeHandler('tool_c'));
    const specs = reg.toSpecs();
    expect(specs.some((s) => s.name === 'tool_c')).toBe(true);
  });
});

describe('ToolRegistry.subset()', () => {
  it('returns registry containing only the known tool when an unknown name is requested', async () => {
    const reg = new ToolRegistry([makeHandler('tool_a'), makeHandler('tool_b')]);
    const sub = reg.subset(['tool_a', 'nonexistent']);
    // known tool is dispatched correctly
    expect(await sub.dispatch('tool_a', {})).toBe('result:tool_a');
    // unknown tool returns error string (dispatch finds no handler)
    const result = await sub.dispatch('nonexistent', {});
    expect(result).toMatch(/\[error.*nonexistent/);
  });

  it('returns an empty registry when all requested names are unknown', async () => {
    const reg = new ToolRegistry([makeHandler('tool_a')]);
    const sub = reg.subset(['ghost', 'phantom']);
    const specs = sub.toSpecs();
    expect(specs).toHaveLength(0);
  });
});

describe('ToolRegistry (subclass support)', () => {
  it('exposes allHandlers() to subclasses for rebuilding filtered registries', () => {
    class Probe extends ToolRegistry {
      handlers() { return this.allHandlers(); }
    }
    const probe = new Probe([makeHandler('tool_a'), makeHandler('tool_b')]);
    expect(probe.handlers().map((h) => h.name).sort()).toEqual(['tool_a', 'tool_b']);
  });
});
