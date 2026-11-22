// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/tools/trust.ts
import { ToolRegistry } from './registry.js';
import type { ToolHandler } from './registry.js';

export type PrincipalKind = 'router' | 'agent' | 'subagent' | 'hook';

export interface Principal {
  kind: PrincipalKind;
  id: string;
  phase?: string;
}

export type ApprovalDecision = 'not-applicable' | 'user-approval' | 'denied';

export interface ApprovalContext {
  principal: Principal;
  toolName: string;
  input: unknown;
}

/** Pure function — no I/O, no side effects, easy to unit test in isolation. */
export type ApprovalPolicy = (ctx: ApprovalContext) => ApprovalDecision;

/**
 * Default bound on the human-approval round trip (`requestApproval`). If no reply lands
 * within this window (e.g. host process disconnected/backgrounded with nothing ever
 * writing a reply), the approval is treated as denied — fail closed, never hang forever.
 */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000;

export interface TrustedToolRegistryOptions {
  /** Keyed by tool name. Tools with no entry default to 'not-applicable' (always allowed). */
  policies: Record<string, ApprovalPolicy>;
  /** Called when a policy returns 'user-approval'. Resolves true (proceed) or false (deny). */
  requestApproval: (ctx: ApprovalContext) => Promise<boolean>;
  /**
   * Milliseconds to wait for `requestApproval()` before treating the round trip as denied.
   * Defaults to `DEFAULT_APPROVAL_TIMEOUT_MS` (2 minutes).
   */
  approvalTimeoutMs?: number;
}

export class TrustedToolRegistry extends ToolRegistry {
  private readonly policies: Record<string, ApprovalPolicy>;
  private readonly requestApprovalFn: (ctx: ApprovalContext) => Promise<boolean>;
  private readonly approvalTimeoutMs: number;
  private readonly principal: Principal;

  constructor(
    handlers: ToolHandler[],
    options: TrustedToolRegistryOptions,
    principal: Principal,
  ) {
    super(handlers);
    this.policies = options.policies;
    this.requestApprovalFn = options.requestApproval;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.principal = principal;
  }

  /** Current options, reusable when reconstructing (subset()/withPrincipal()). */
  private currentOptions(): TrustedToolRegistryOptions {
    return {
      policies: this.policies,
      requestApproval: this.requestApprovalFn,
      approvalTimeoutMs: this.approvalTimeoutMs,
    };
  }

  /** Re-stamp with a new principal (e.g. per-subagent-spawn), same policies/requestApproval. */
  withPrincipal(principal: Principal): TrustedToolRegistry {
    return new TrustedToolRegistry(this.allHandlers(), this.currentOptions(), principal);
  }

  override subset(names: string[]): TrustedToolRegistry {
    const base = super.subset(names);
    // NOTE (pre-applied fix — see plan's Advisory Findings): `base` is statically typed as
    // `ToolRegistry` (super.subset()'s declared return type), not `TrustedToolRegistry`.
    // TypeScript's protected-member rule only permits access through `this` or an
    // expression whose static type is the subclass itself — accessing `base.allHandlers()`
    // here would be a `tsc --strict` protected-access violation (same class of problem as
    // `withTrust()` below). Use the already-public `toSpecs()`/`get()` pair instead, exactly
    // as `withTrust()` does, so this compiles clean on the first pass.
    const handlers = base
      .toSpecs()
      .map((s) => base.get(s.name))
      .filter((h): h is ToolHandler => h !== undefined);
    return new TrustedToolRegistry(handlers, this.currentOptions(), this.principal);
  }

  /**
   * Races `promise` against `this.approvalTimeoutMs`. If the timeout elapses first, resolves
   * to `false` (not approved) — never rejects on timeout, so callers can treat a timeout
   * exactly like an explicit denial without extra branching.
   */
  private async withApprovalTimeout(promise: Promise<boolean>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.approvalTimeoutMs);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }

  override async dispatch(name: string, input: unknown): Promise<string> {
    const policy = this.policies[name];
    let decision: ApprovalDecision;
    if (!policy) {
      decision = 'not-applicable';
    } else {
      try {
        decision = policy({ principal: this.principal, toolName: name, input });
      } catch {
        // Fail closed: a policy that throws (bug, IPC error, etc.) must never silently
        // fall through to allow — treat it exactly like an explicit 'denied' decision.
        decision = 'denied';
      }
    }

    if (decision === 'user-approval') {
      let approved: boolean;
      try {
        approved = await this.withApprovalTimeout(
          this.requestApprovalFn({ principal: this.principal, toolName: name, input }),
        );
      } catch {
        // Fail closed: an approval-prompt IPC/timeout error must never silently fall
        // through to allow — treat it exactly like the user rejecting the prompt.
        approved = false;
      }
      if (!approved) {
        return `[denied: "${name}" rejected by user approval for principal "${this.principal.id}"]`;
      }
      return super.dispatch(name, input);
    }

    if (decision !== 'not-applicable') {
      // Fail closed: any decision value that is not exactly one of the three known
      // ApprovalDecision literals (policy-author typo, missing return, accidentally
      // returned Promise, etc.) must never silently fall through to allow.
      return `[denied: "${name}" blocked by trust policy for principal "${this.principal.id}"]`;
    }

    return super.dispatch(name, input);
  }
}

/** Wrap a plain ToolRegistry with trust-gated dispatch, stamped with the given principal. */
export function withTrust(
  registry: ToolRegistry,
  options: TrustedToolRegistryOptions,
  principal: Principal,
): TrustedToolRegistry {
  // Cast is safe: allHandlers() is protected-but-accessible from this same module via a
  // same-package subclass trick, OR (simpler) registry.ts's allHandlers() is called through
  // a thin same-file subclass. Implementer note: since `allHandlers()` is `protected`, calling
  // it from a *different* class instance requires `registry` to already be that subclass, or
  // `ToolRegistry` must expose one more `package-private` bridge. Simplest concrete fix used
  // here: give `ToolRegistry.allHandlers()` `protected` visibility AND have `withTrust` build
  // its initial handler list via `registry.subset(registry.toSpecs().map(s => s.name))`'s
  // public `.toSpecs()` name list plus `.get(name)` (both already public), avoiding any need
  // for `withTrust` itself to touch a protected member from outside the class hierarchy.
  const names = registry.toSpecs().map((s) => s.name);
  const handlers = names.map((n) => registry.get(n)).filter((h): h is ToolHandler => h !== undefined);
  return new TrustedToolRegistry(handlers, options, principal);
}
