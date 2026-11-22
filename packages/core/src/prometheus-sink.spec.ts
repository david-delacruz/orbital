// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-observer/src/sinks/prometheus.spec.ts
// Rewritten to import Sink/AgentRunEvent from the published @ai-craft/agent-observer
// package instead of ai-craft-internal relative paths (../core/event-bus.js, ../core/types.js) —
// the published 0.1.0 dependency does not itself ship this sink; see docs/decisions/0001.
import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'node:http';
import { PrometheusExporter } from './prometheus-sink.js';
import type { AgentRunEvent } from '@ai-craft/agent-observer';

function makeRunComplete(overrides: Partial<AgentRunEvent> = {}): AgentRunEvent {
  return {
    event_type: 'run_complete',
    run_id: 'run-prom-001',
    turn: 2,
    ts: '2026-07-01T00:00:00Z',
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    latency_ms: 300,
    cost_usd: 0.0015,
    usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150, token_source: 'api' },
    ...overrides,
  };
}

function httpGet(url: string): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks as unknown as Uint8Array<ArrayBuffer>[]).toString(),
        }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

describe('PrometheusExporter', () => {
  let exporter: PrometheusExporter | null = null;

  afterEach(async () => {
    if (exporter) {
      await exporter.close();
      exporter = null;
    }
  });

  it('PROM-P5-1201: server starts and exposes a port after ready resolves', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    expect(exporter.port).toBeGreaterThan(0);
  });

  it('PROM-P5-1202: GET /metrics returns 200 with text/plain; version=0.0.4 content-type', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    const { statusCode, headers } = await httpGet(`http://localhost:${exporter.port}/metrics`);
    expect(statusCode).toBe(200);
    expect(headers['content-type']).toContain('text/plain');
    expect(headers['content-type']).toContain('version=0.0.4');
  });

  it('PROM-P5-1203: run_complete event updates latency_ms_sum in /metrics output', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    exporter.onEvent(makeRunComplete({ latency_ms: 500 }));
    const { body } = await httpGet(`http://localhost:${exporter.port}/metrics`);
    expect(body).toContain('agent_observer_latency_ms_sum');
    expect(body).toContain('500');
  });

  it('PROM-P5-1204: run_complete event updates tokens_total in /metrics output', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    exporter.onEvent(makeRunComplete({ usage: { input_tokens: 200, output_tokens: 80, total_tokens: 280, token_source: 'api' } }));
    const { body } = await httpGet(`http://localhost:${exporter.port}/metrics`);
    expect(body).toContain('agent_observer_tokens_total');
    expect(body).toContain('type="input"');
    expect(body).toContain('type="output"');
  });

  it('PROM-P5-1205: run_complete event updates cost_usd_total in /metrics output', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    exporter.onEvent(makeRunComplete({ cost_usd: 0.0042 }));
    const { body } = await httpGet(`http://localhost:${exporter.port}/metrics`);
    expect(body).toContain('agent_observer_cost_usd_total');
    expect(body).toContain('0.0042');
  });

  it('PROM-P5-1206: error event increments agent_observer_errors_total', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    exporter.onEvent({
      event_type: 'error',
      run_id: 'run-err-001',
      turn: 1,
      ts: '2026-07-01T00:00:00Z',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      error: { message: 'timeout' },
    });
    const { body } = await httpGet(`http://localhost:${exporter.port}/metrics`);
    expect(body).toContain('agent_observer_errors_total');
    expect(body).toContain('1');
  });

  it('PROM-P5-1207: multiple run_complete events accumulate (latency sums)', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    exporter.onEvent(makeRunComplete({ latency_ms: 100 }));
    exporter.onEvent(makeRunComplete({ latency_ms: 200 }));
    const { body } = await httpGet(`http://localhost:${exporter.port}/metrics`);
    // Sum should be 300
    expect(body).toMatch(/agent_observer_latency_ms_sum\{[^}]*\} 300/);
    // Count should be 2
    expect(body).toMatch(/agent_observer_latency_ms_count\{[^}]*\} 2/);
  });

  it('PROM-P5-1208: GET /unknown-path returns 404', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    const { statusCode } = await httpGet(`http://localhost:${exporter.port}/not-found`);
    expect(statusCode).toBe(404);
  });

  it('PROM-P5-1209: close() shuts down the server', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    const port = exporter.port;
    await exporter.close();
    exporter = null;
    await expect(httpGet(`http://localhost:${port}/metrics`)).rejects.toThrow();
  });

  it('PROM-P5-1211: ready rejects if port is already in use', async () => {
    // Bind a server to a port, then try to bind PrometheusExporter to the same port
    const blocker = await new Promise<http.Server>((resolve) => {
      const s = http.createServer();
      s.listen(0, () => resolve(s));
    });
    const port = (blocker.address() as { port: number }).port;

    const badExporter = new PrometheusExporter({ port });
    await expect(badExporter.ready).rejects.toThrow();

    await new Promise<void>((r) => blocker.close(() => r()));
  });

  it('PROM-P5-1212: two exporters bound to the same explicit port — second exposes the bind failure via `.ready` and `.degraded`, without crashing', async () => {
    const first = new PrometheusExporter({ port: 0 });
    await first.ready;
    const port = first.port;

    const second = new PrometheusExporter({ port });
    await expect(second.ready).rejects.toThrow(/EADDRINUSE/);
    expect(second.degraded).toBe(true);

    await first.close();
  });

  it('PROM-P5-1213: constructing a second exporter on an in-use port WITHOUT ever awaiting or catching `.ready` does not produce a process-level unhandledRejection (crash-risk regression)', async () => {
    const first = new PrometheusExporter({ port: 0 });
    await first.ready;
    const port = first.port;

    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);

    // Deliberately do NOT touch `.ready` — this reproduces the real bug shape
    // (createRunObserver() never awaits/catches PrometheusExporter's `.ready`).
    const second = new PrometheusExporter({ port });

    // Give the rejection's microtask queue (and any unhandledRejection check) time to run.
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    process.off('unhandledRejection', onUnhandledRejection);

    expect(unhandled).toEqual([]);
    expect(second.degraded).toBe(true);

    await first.close();
  });

  it('PROM-P5-1210: label values with double-quotes are escaped in output', async () => {
    exporter = new PrometheusExporter({ port: 0 });
    await exporter.ready;
    exporter.onEvent(makeRunComplete({ model: 'claude-"special"-4' }));
    const { body } = await httpGet(`http://localhost:${exporter.port}/metrics`);
    // Quotes in label values must be escaped as \"
    expect(body).toContain('\\"');
  });
});
