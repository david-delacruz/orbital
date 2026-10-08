import type { LLMClient, ChatRequest, ChatResponse, Usage } from '@ai-craft/agent-llm';
import { EventBus, RunSession, computeCost, type AgentUsage } from '@ai-craft/agent-observer';
import type { BudgetGate, ContextGate } from '@orbital/core';

export class ContextGateHaltError extends Error {
  constructor(percentFull: number) {
    super(`ContextGate halted before dispatching chat() call: ${(percentFull * 100).toFixed(1)}% of context window used`);
    this.name = 'ContextGateHaltError';
  }
}

export interface InstrumentClientOpts {
  budgetGate: BudgetGate;
  contextGate: ContextGate;
  bus: EventBus;
  runId: string;
  /** Called once per chat() that passed the context gate, immediately before the wrapped client is
   *  called. The multi-namespace run uses it to tell which namespaces actually cost a model call. */
  onModelCall?: () => void;
}

function toAgentUsage(usage: Usage): AgentUsage {
  const total = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheCreationTokens ?? 0);
  return {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    total_tokens: total,
    token_source: 'api',
  };
}

/** Wraps a real LLMClient so every chat() call feeds a shared per-run BudgetGate and a
 *  per-investigation ContextGate, and emits a run_complete/error event on the shared EventBus —
 *  without any investigation file (packages/orbit-workloads) knowing this wrapping exists. See
 *  this plan's Durable Decisions 2-4 and 8. Safe to spread `{...client}` because every real
 *  LLMClient factory in this codebase (createOpenAI, createModelRouter) returns a plain object
 *  literal, not a class instance — verified by reading both implementations.
 *
 *  BudgetGate is fed usage here (recordUsage) but is NOT checked per-call: per this plan's
 *  Durable Decision 5, BudgetGate is checked once per investigation, before the investigation
 *  starts (packages/orchestrator/src/run.ts, P3.5) — not inside every chat() call. Only
 *  ContextGate is checked before dispatch here. */
export function instrumentClient(client: LLMClient, opts: InstrumentClientOpts): LLMClient {
  const session = new RunSession(opts.bus, client.provider, client.model.id, { runId: opts.runId });

  const instrumented: LLMClient = {
    ...client,
    with(overrides) {
      return instrumentClient(client.with(overrides), opts);
    },
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const gateResult = opts.contextGate.check();
      // Only 'halt' is handled below. 'compact' (the 70-90% context-full warning zone) falls
      // through and dispatches exactly like 'continue' — intentionally not yet handled,
      // matching the stream() passthrough gap documented below; a future-phase concern.
      if (gateResult.action === 'halt') {
        // Unlike a genuine LLMClient.chat() failure (which calls session.error(err) below AND
        // rethrows — dual-channel), a gate halt only throws here; it never touches session/the
        // bus first. Intentional for now: the immediate caller gets a real typed error, and
        // bus-level observability for gate halts is deferred to whichever future phase wires
        // PrometheusExporter/the control-room UI to this bus.
        throw new ContextGateHaltError(opts.contextGate.percentFull());
      }
      const start = Date.now();
      opts.onModelCall?.();
      try {
        const resp = await client.chat(req);
        const latencyMs = Date.now() - start;
        opts.budgetGate.recordUsage(resp.usage);
        opts.contextGate.recordUsage(resp.usage);
        // RunSession.complete() has NO cost parameter (confirmed by reading its compiled
        // implementation) — it can never populate AgentRunEvent.cost_usd, which would leave
        // Prometheus's agent_observer_cost_usd_total permanently at 0. computeCost() is the real,
        // exported helper for this; it returns null for any provider/model pair with no known
        // price (coalesced to 0 here, not thrown). session.emit() (not .complete()) is used
        // directly because it is the only public method that can carry cost_usd through.
        const costUsd = computeCost(
          client.provider, client.model.id, resp.usage.inputTokens, resp.usage.outputTokens,
        ) ?? 0;
        session.emit({
          event_type: 'run_complete', latency_ms: latencyMs, usage: toAgentUsage(resp.usage), cost_usd: costUsd,
        });
        return resp;
      } catch (err) {
        session.error(err);
        throw err;
      }
    },
    // stream() is never called by any current investigation (grep-confirmed) — passed through
    // unwrapped, undocumented gap noted in this plan's Risks, not fixed this phase.
  };
  return instrumented;
}
