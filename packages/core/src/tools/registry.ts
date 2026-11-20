// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/tools/registry.ts
import type { ToolSpec } from '@ai-craft/agent-llm';

export interface ToolHandler {
  name: string;
  description: string;
  /**
   * JSON Schema describing the tool's input. Used by the loop to expose
   * the tool to the LLM via `ChatRequest.tools`. Optional for legacy
   * handlers; when omitted, an empty `{type: 'object'}` schema is used,
   * which leaves input shape entirely up to the LLM.
   */
  inputSchema?: object;
  execute(input: unknown): Promise<string>;
}

export class ToolRegistry {
  private readonly tools: Map<string, ToolHandler>;

  constructor(handlers: ToolHandler[] = []) {
    this.tools = new Map(handlers.map((h) => [h.name, h]));
  }

  get(name: string): ToolHandler | undefined {
    return this.tools.get(name);
  }

  /**
   * Translate the registry into the `ToolSpec[]` shape the LLM client
   * expects. Tools without an `inputSchema` get an empty object schema
   * so the call still type-checks.
   */
  toSpecs(): ToolSpec[] {
    return [...this.tools.values()].map((h) => ({
      name: h.name,
      description: h.description,
      inputSchema: h.inputSchema ?? { type: 'object', properties: {} },
    }));
  }

  /**
   * Add or replace a handler at runtime. Enables post-construction extension
   * (e.g. adding mirage tool, explore tools at runtime without reconstructing
   * the registry from scratch).
   */
  add(handler: ToolHandler): void {
    this.tools.set(handler.name, handler);
  }

  /**
   * Subset the registry to a named tool list. Unknown names are silently
   * skipped in tests (NODE_ENV=test guard) but emit a console.warn in
   * production to surface misconfigured tool name lists early.
   */
  subset(names: string[]): ToolRegistry {
    const handlers: ToolHandler[] = [];
    for (const n of names) {
      const h = this.tools.get(n);
      if (h) {
        handlers.push(h);
      } else if (process.env['NODE_ENV'] !== 'test') {
        console.warn(`[ToolRegistry.subset] unknown tool name "${n}" — skipped`);
      }
    }
    return new ToolRegistry(handlers);
  }

  /** Package-internal: lets subclasses (e.g. TrustedToolRegistry) rebuild a filtered
   *  handler list without duplicating the private Map. Not part of the public API surface
   *  consumed outside this package. */
  protected allHandlers(): ToolHandler[] {
    return [...this.tools.values()];
  }

  async dispatch(name: string, input: unknown): Promise<string> {
    const handler = this.tools.get(name);
    if (!handler) return `[error: unknown tool "${name}"]`;
    return handler.execute(input);
  }
}
