// New composition wrapper (not ported) — wires @ai-craft/agent-observer's EventBus/RunSession
// to the temporary PrometheusExporter sink extracted in ./prometheus-sink.ts. See
// docs/decisions/0001-runtime-and-reuse.md for why PrometheusExporter is a temporary extraction.
import { EventBus, RunSession } from '@ai-craft/agent-observer';
import { PrometheusExporter } from './prometheus-sink.js';

export interface CreateRunObserverOpts {
  provider?: string;
  model?: string | null;
  /** Port for the attached PrometheusExporter's /metrics server. Defaults to
   *  PrometheusExporter's own default (9464). Pass 0 for an ephemeral port. */
  port?: number;
}

export interface RunObserver {
  bus: EventBus;
  session: RunSession;
  prometheus: PrometheusExporter;
}

/**
 * Constructs a PrometheusExporter, registers it on a new EventBus, and
 * constructs a RunSession bound to that bus — the standard observability
 * wiring for a single agent run.
 */
export function createRunObserver(opts?: CreateRunObserverOpts): RunObserver {
  const prometheus = new PrometheusExporter({ port: opts?.port });
  const bus = new EventBus();
  bus.register(prometheus);
  const session = new RunSession(bus, opts?.provider ?? 'unknown', opts?.model ?? null);

  return { bus, session, prometheus };
}
