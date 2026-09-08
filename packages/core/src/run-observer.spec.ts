// New composition wrapper (not ported) — wires @ai-craft/agent-observer's EventBus/RunSession
// to the temporary PrometheusExporter sink extracted in ./prometheus-sink.ts. See
// docs/decisions/0001-runtime-and-reuse.md for why PrometheusExporter is a temporary extraction.
import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'node:http';
import { EventBus, RunSession } from '@ai-craft/agent-observer';
import { PrometheusExporter } from './prometheus-sink.js';
import { createRunObserver } from './run-observer.js';

function httpGet(url: string): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

describe('createRunObserver', () => {
  let observer: ReturnType<typeof createRunObserver> | null = null;

  afterEach(async () => {
    if (observer) {
      await observer.prometheus.close();
      observer = null;
    }
  });

  it('returns a bus, session, and prometheus exporter wired together', () => {
    observer = createRunObserver({ port: 0 });
    expect(observer.bus).toBeInstanceOf(EventBus);
    expect(observer.session).toBeInstanceOf(RunSession);
    expect(observer.prometheus).toBeInstanceOf(PrometheusExporter);
  });

  it('publishes run_complete events from the session to the attached prometheus exporter /metrics endpoint', async () => {
    observer = createRunObserver({ provider: 'anthropic', model: 'claude-sonnet-4-6', port: 0 });
    await observer.prometheus.ready;

    observer.session.complete(250, { input_tokens: 10, output_tokens: 5, total_tokens: 15, token_source: 'api' });

    const { statusCode, body } = await httpGet(`http://localhost:${observer.prometheus.port}/metrics`);
    expect(statusCode).toBe(200);
    expect(body).toContain('agent_observer_events_total{event_type="run_complete"} 1');
  });
});
