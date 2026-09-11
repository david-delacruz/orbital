import type { LLMClient } from '@ai-craft/agent-llm';
import { createModelRouter } from '@orbital/core';

export interface CreateTriageClientOptions {
  local: LLMClient;
  /** Never called unless `fallback: 'byo'` is explicitly passed — defaults to 'fail' so
   *  cluster data never leaves the local model without an explicit operator opt-in
   *  (plan_v1.md "Decisions fixed for v1"). */
  emergencyFallback: LLMClient;
  fallback?: 'byo' | 'fail';
}

/** The ONLY tier that uses createModelRouter's fallback contract — verdict-writing (the BYO
 *  frontier tier) has no "local" tier to fall back from and is wired directly, unwrapped,
 *  wherever it is constructed (mirrors orbit-identity's/orbit-workloads'/orbit-network's own
 *  model-tier.ts). */
export function createTriageClient(opts: CreateTriageClientOptions): LLMClient {
  return createModelRouter({
    local: opts.local,
    byo: opts.emergencyFallback,
    fallback: opts.fallback ?? 'fail',
  });
}
