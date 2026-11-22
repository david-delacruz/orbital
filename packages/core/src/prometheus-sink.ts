// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-observer/src/sinks/prometheus.ts
// Rewritten to import Sink/AgentRunEvent from the published @ai-craft/agent-observer
// package instead of ai-craft-internal relative paths (../core/event-bus.js, ../core/types.js) —
// the published 0.1.0 dependency does not itself ship this sink; see docs/decisions/0001.
// TEMPORARY: delete this file in Phase 1 once ai-craft publishes agent-observer@0.2.0 (which
// ships PrometheusExporter natively) and Orbital re-pins to it.
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentRunEvent, Sink } from '@ai-craft/agent-observer';

export interface PrometheusExporterOptions {
  port?: number;   // default: 9464
  path?: string;   // default: '/metrics'
}

type LabelSet = Record<string, string>;

function escapeLabel(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
}

function renderLabels(labels: LabelSet): string {
  const pairs = Object.entries(labels)
    .map(([k, v]) => `${k}="${escapeLabel(v)}"`)
    .join(',');
  return `{${pairs}}`;
}

function labelKey(labels: LabelSet): string {
  return JSON.stringify(labels);
}

/**
 * Exposes an HTTP /metrics endpoint in Prometheus text format.
 * Implements Sink — attach to an EventBus to collect agent observability data.
 */
export class PrometheusExporter implements Sink {
  private readonly _server: Server;
  private readonly _path: string;
  private _port = 0;

  // Counters and gauges
  private _eventCounts = new Map<string, number>();          // event_type → count
  private _latencySum = new Map<string, number>();           // label key → sum
  private _latencyCount = new Map<string, number>();         // label key → count
  private _latencyLabels = new Map<string, LabelSet>();      // label key → labels
  private _tokensIn = new Map<string, number>();             // label key → count
  private _tokensOut = new Map<string, number>();            // label key → count
  private _tokenLabels = new Map<string, LabelSet>();        // label key → labels
  private _costTotal = new Map<string, number>();            // label key → usd
  private _costLabels = new Map<string, LabelSet>();         // label key → labels
  private _errorsTotal = 0;
  private _degraded = false;

  readonly ready: Promise<void>;

  constructor(options?: PrometheusExporterOptions) {
    const port = options?.port ?? 9464;
    this._path = options?.path ?? '/metrics';

    this._server = createServer(
      (req: IncomingMessage, res: ServerResponse) => this._handleRequest(req, res),
    );

    this.ready = new Promise<void>((resolve, reject) => {
      this._server.on('error', reject);
      this._server.listen(port, () => {
        const addr = this._server.address() as AddressInfo;
        this._port = addr.port;
        resolve();
      });
    });

    // Guard against an unhandled rejection crashing the process (Node 22
    // terminates on unhandled rejections) when a caller never awaits or
    // catches `.ready` — e.g. via createRunObserver(). This attaches a
    // handler to `this.ready` itself, so the promise is never "unobserved";
    // callers that DO `await`/`.catch()` `this.ready` still see the original
    // rejection normally (multiple handlers on one promise all run).
    // Metrics collection (onEvent) is independent of the HTTP server and
    // keeps working in-memory even when the bind failed.
    this.ready.catch((err: unknown) => {
      this._degraded = true;
      console.error('[PrometheusExporter] failed to bind /metrics server, exporter is degraded:', err);
    });
  }

  get port(): number {
    return this._port;
  }

  /** True once the /metrics HTTP server has failed to bind (e.g. port in use). */
  get degraded(): boolean {
    return this._degraded;
  }

  onEvent(event: AgentRunEvent): void {
    // events_total counter
    const prev = this._eventCounts.get(event.event_type) ?? 0;
    this._eventCounts.set(event.event_type, prev + 1);

    if (event.event_type === 'run_complete') {
      const labels: LabelSet = {
        provider: event.provider ?? '',
        model: event.model ?? '',
      };
      const key = labelKey(labels);
      const latencyMs = Number.isFinite(event.latency_ms) ? (event.latency_ms as number) : 0;
      const costUsd = Number.isFinite(event.cost_usd) ? (event.cost_usd as number) : 0;
      this._latencyLabels.set(key, labels);
      this._latencySum.set(key, (this._latencySum.get(key) ?? 0) + latencyMs);
      this._latencyCount.set(key, (this._latencyCount.get(key) ?? 0) + 1);

      this._costLabels.set(key, labels);
      this._costTotal.set(key, (this._costTotal.get(key) ?? 0) + costUsd);

      if (event.usage) {
        const inLabels: LabelSet = { type: 'input', provider: event.provider ?? '', model: event.model ?? '' };
        const outLabels: LabelSet = { type: 'output', provider: event.provider ?? '', model: event.model ?? '' };
        const inKey = labelKey(inLabels);
        const outKey = labelKey(outLabels);
        const inputTokens = Number.isFinite(event.usage.input_tokens) ? (event.usage.input_tokens as number) : 0;
        const outputTokens = Number.isFinite(event.usage.output_tokens) ? (event.usage.output_tokens as number) : 0;
        this._tokenLabels.set(inKey, inLabels);
        this._tokenLabels.set(outKey, outLabels);
        this._tokensIn.set(inKey, (this._tokensIn.get(inKey) ?? 0) + inputTokens);
        this._tokensOut.set(outKey, (this._tokensOut.get(outKey) ?? 0) + outputTokens);
      }
    }

    if (event.event_type === 'error') {
      this._errorsTotal++;
    }
  }

  close(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this._server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  private _buildMetrics(): string {
    const lines: string[] = [];

    // agent_observer_events_total
    lines.push('# HELP agent_observer_events_total Total number of agent events by type');
    lines.push('# TYPE agent_observer_events_total counter');
    for (const [eventType, count] of this._eventCounts) {
      lines.push(`agent_observer_events_total{event_type="${escapeLabel(eventType)}"} ${count}`);
    }

    // agent_observer_latency_ms_sum / count
    lines.push('# HELP agent_observer_latency_ms Total latency in milliseconds');
    lines.push('# TYPE agent_observer_latency_ms summary');
    for (const [key, labels] of this._latencyLabels) {
      const labelStr = renderLabels(labels);
      lines.push(`agent_observer_latency_ms_sum${labelStr} ${this._latencySum.get(key) ?? 0}`);
      lines.push(`agent_observer_latency_ms_count${labelStr} ${this._latencyCount.get(key) ?? 0}`);
    }

    // agent_observer_tokens_total
    lines.push('# HELP agent_observer_tokens_total Total tokens by type');
    lines.push('# TYPE agent_observer_tokens_total counter');
    for (const [key, labels] of this._tokenLabels) {
      const labelStr = renderLabels(labels);
      if (labels.type === 'input') {
        lines.push(`agent_observer_tokens_total${labelStr} ${this._tokensIn.get(key) ?? 0}`);
      } else {
        lines.push(`agent_observer_tokens_total${labelStr} ${this._tokensOut.get(key) ?? 0}`);
      }
    }

    // agent_observer_cost_usd_total
    lines.push('# HELP agent_observer_cost_usd_total Total cost in USD');
    lines.push('# TYPE agent_observer_cost_usd_total counter');
    for (const [key, labels] of this._costLabels) {
      const labelStr = renderLabels(labels);
      lines.push(`agent_observer_cost_usd_total${labelStr} ${this._costTotal.get(key) ?? 0}`);
    }

    // agent_observer_errors_total
    lines.push('# HELP agent_observer_errors_total Total number of error events');
    lines.push('# TYPE agent_observer_errors_total counter');
    lines.push(`agent_observer_errors_total ${this._errorsTotal}`);

    return lines.join('\n') + '\n';
  }

  private _handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? '/';

    if (url === this._path) {
      const body = this._buildMetrics();
      res.writeHead(200, {
        'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }
}
