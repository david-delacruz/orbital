import type { AuditStore, ToolRegistry } from '@orbital/core';
import type { LLMClient } from '@ai-craft/agent-llm';

export interface InvestigationContext {
  registry: ToolRegistry;
  namespace: string;
  triageClient: LLMClient;
  verdictClient: LLMClient;
  /** Every investigation calls appendVerdict(store, verdict) before returning — see
   *  orbital/CLAUDE.md's hard rule and this plan's Durable Decisions. */
  store: AuditStore;
  /** ISO timestamp injected for determinism in tests; defaults to `new Date().toISOString()`. */
  now?: () => string;
  /** Which investigation is running; stamped into the verdict fingerprint. Set by runInvestigation(). */
  investigationKind?: string;
  /** Skips the model call when the data an investigation just read is unchanged since its last
   *  successful run (see core/cost-guards.ts). Optional: absent means always call the model. */
  inputGate?: { unchanged(kind: string, data: unknown): boolean };
}
