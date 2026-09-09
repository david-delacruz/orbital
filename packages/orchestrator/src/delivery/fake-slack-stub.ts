import { createServer } from 'node:http';

export interface FakeSlackStubHandle {
  url: string;
  received: Array<{ text: string }>;
  close: () => Promise<void>;
}

/**
 * Orchestrator-owned deterministic fake Slack incoming-webhook stub for the exit gate's
 * delivery accept line — same node:http pattern as evals/src/stub-servers/*.ts (Phase 2), but
 * this stub captures every request instead of routing a canned response, since the exit gate
 * needs to assert what WAS delivered, not feed a scripted model response. Test infrastructure
 * only; never imported from packages/orchestrator/src/delivery/{slack,webhook}.ts's own
 * production code path.
 */
export function startFakeSlackStub(): Promise<FakeSlackStubHandle> {
  const received: Array<{ text: string }> = [];
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push(JSON.parse(body || '{}'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    server.listen(0, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        received,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
