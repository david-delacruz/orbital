// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/tools/trust.spec.ts
import { describe, it, expect, vi } from 'vitest';
import { ToolRegistry } from './registry.js';
import type { ToolHandler } from './registry.js';
import { TrustedToolRegistry, withTrust } from './trust.js';
import type { ApprovalPolicy, Principal } from './trust.js';

const principal: Principal = { kind: 'agent', id: 'component-builder', phase: 'component-builder' };

const makeHandler = (name: string, execute?: () => Promise<string>): ToolHandler => ({
  name,
  description: `handler ${name}`,
  execute: execute ?? (async () => `result:${name}`),
});

describe('TrustedToolRegistry.dispatch()', () => {
  it('not-applicable (no policy registered) passes through unchanged', async () => {
    const reg = withTrust(new ToolRegistry([makeHandler('tool_a')]), {
      policies: {},
      requestApproval: async () => true,
    }, principal);
    expect(await reg.dispatch('tool_a', {})).toBe('result:tool_a');
  });

  it('not-applicable (unknown tool name) behaves like base ToolRegistry', async () => {
    const reg = withTrust(new ToolRegistry([]), { policies: {}, requestApproval: async () => true }, principal);
    expect(await reg.dispatch('nonexistent', {})).toMatch(/\[error.*nonexistent/);
  });

  it('denied never calls execute()', async () => {
    const execute = vi.fn(async () => 'should-not-run');
    const denyAll: ApprovalPolicy = () => 'denied';
    const reg = withTrust(new ToolRegistry([makeHandler('bash', execute)]), {
      policies: { bash: denyAll },
      requestApproval: async () => true,
    }, principal);
    const result = await reg.dispatch('bash', {});
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatch(/denied/i);
  });

  it('user-approval proceeds when requestApproval resolves true', async () => {
    const execute = vi.fn(async () => 'ran');
    const askApproval: ApprovalPolicy = () => 'user-approval';
    const reg = withTrust(new ToolRegistry([makeHandler('bash', execute)]), {
      policies: { bash: askApproval },
      requestApproval: async () => true,
    }, principal);
    expect(await reg.dispatch('bash', {})).toBe('ran');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('user-approval blocks when requestApproval resolves false, without calling execute()', async () => {
    const execute = vi.fn(async () => 'should-not-run');
    const askApproval: ApprovalPolicy = () => 'user-approval';
    const reg = withTrust(new ToolRegistry([makeHandler('bash', execute)]), {
      policies: { bash: askApproval },
      requestApproval: async () => false,
    }, principal);
    const result = await reg.dispatch('bash', {});
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatch(/denied|rejected/i);
  });

  it('policy receives the exact principal + toolName + input passed to dispatch()', async () => {
    const seen: unknown[] = [];
    const capture: ApprovalPolicy = (ctx) => { seen.push(ctx); return 'not-applicable'; };
    const reg = withTrust(new ToolRegistry([makeHandler('bash')]), {
      policies: { bash: capture },
      requestApproval: async () => true,
    }, principal);
    await reg.dispatch('bash', { cmd: 'ls' });
    expect(seen).toEqual([{ principal, toolName: 'bash', input: { cmd: 'ls' } }]);
  });
});

describe('TrustedToolRegistry.dispatch() fail-closed on exceptions', () => {
  it('a policy that throws is treated as denied and never calls execute()', async () => {
    const execute = vi.fn(async () => 'should-not-run');
    const throwingPolicy: ApprovalPolicy = () => {
      throw new Error('policy blew up');
    };
    const reg = withTrust(new ToolRegistry([makeHandler('bash', execute)]), {
      policies: { bash: throwingPolicy },
      requestApproval: async () => true,
    }, principal);
    const result = await reg.dispatch('bash', {});
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatch(/denied/i);
  });

  it('a requestApproval that rejects is treated as denied and never calls execute()', async () => {
    const execute = vi.fn(async () => 'should-not-run');
    const askApproval: ApprovalPolicy = () => 'user-approval';
    const reg = withTrust(new ToolRegistry([makeHandler('bash', execute)]), {
      policies: { bash: askApproval },
      requestApproval: async () => {
        throw new Error('approval IPC timed out');
      },
    }, principal);
    const result = await reg.dispatch('bash', {});
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatch(/denied/i);
  });
});

describe('TrustedToolRegistry.dispatch() exhaustiveness guard', () => {
  it('an unrecognized decision value is treated as denied and never calls execute()', async () => {
    const execute = vi.fn(async () => 'should-not-run');
    // Simulates a policy-author typo / missing return — cast bypasses the type system
    // the same way a real bug would slip past it at runtime.
    const invalidPolicy = (() => 'maybe') as unknown as ApprovalPolicy;
    const reg = withTrust(new ToolRegistry([makeHandler('bash', execute)]), {
      policies: { bash: invalidPolicy },
      requestApproval: async () => true,
    }, principal);
    const result = await reg.dispatch('bash', {});
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatch(/denied/i);
  });
});

describe('TrustedToolRegistry.dispatch() approval timeout', () => {
  it('a requestApproval that never resolves times out and denies, execute() never called', async () => {
    vi.useFakeTimers();
    try {
      const execute = vi.fn(async () => 'should-not-run');
      const askApproval: ApprovalPolicy = () => 'user-approval';
      const reg = withTrust(new ToolRegistry([makeHandler('bash', execute)]), {
        policies: { bash: askApproval },
        // Never settles — simulates a host process disconnected/backgrounded with no
        // reply ever landing in responses.ndjson.
        requestApproval: () => new Promise<boolean>(() => {}),
      }, principal);

      const dispatchPromise = reg.dispatch('bash', {});
      await vi.advanceTimersByTimeAsync(120_000);
      const result = await dispatchPromise;

      expect(execute).not.toHaveBeenCalled();
      expect(result).toMatch(/denied|rejected/i);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TrustedToolRegistry.subset()', () => {
  it('preserves trust-wrapping (policies + requestApproval + principal) through subset()', async () => {
    const execute = vi.fn(async () => 'should-not-run');
    const denyAll: ApprovalPolicy = () => 'denied';
    const reg = withTrust(new ToolRegistry([makeHandler('bash', execute), makeHandler('other')]), {
      policies: { bash: denyAll },
      requestApproval: async () => true,
    }, principal);
    const sub = reg.subset(['bash']);
    expect(sub).toBeInstanceOf(TrustedToolRegistry);
    const result = await sub.dispatch('bash', {});
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatch(/denied/i);
  });
});

describe('TrustedToolRegistry.withPrincipal()', () => {
  it('re-stamps the principal without losing policies', async () => {
    const seen: Principal[] = [];
    const capture: ApprovalPolicy = (ctx) => { seen.push(ctx.principal); return 'not-applicable'; };
    const reg = withTrust(new ToolRegistry([makeHandler('bash')]), {
      policies: { bash: capture },
      requestApproval: async () => true,
    }, principal);
    const restamped = reg.withPrincipal({ kind: 'agent', id: 'code-reviewer', phase: 'code-reviewer' });
    await restamped.dispatch('bash', {});
    expect(seen).toEqual([{ kind: 'agent', id: 'code-reviewer', phase: 'code-reviewer' }]);
  });
});
