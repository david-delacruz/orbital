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
}
