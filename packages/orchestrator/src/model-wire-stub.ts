import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

/** Test/evals stub that speaks the Anthropic Messages and OpenAI chat-completions wire formats.
 *
 *  It lets the REAL agent-llm clients be exercised over HTTP (path, auth header, model, max_tokens,
 *  error mapping) with no internet and no real key. It records only a classification of the
 *  presented key (ok/missing/mismatch), never the key itself, and logs nothing unless
 *  STUB_LOG=1 (and then never a key). Test infrastructure only; production code never imports it. */

export interface ModelWireStubOptions {
  port?: number;
  host?: string;
  /** sha256 hex of the key the stub accepts. When undefined any non-empty key is accepted. */
  expectedKeySha256?: string;
  /** Text returned as the assistant message. */
  text?: string;
  /** Hold every model response (including the 401) for this many milliseconds. /healthz is not delayed. */
  delayMs?: number;
}

export interface WireRequestRecord {
  path: string;
  auth: 'ok' | 'missing' | 'mismatch';
  model?: string;
  maxTokens?: number;
}

export interface ModelWireStubHandle {
  url: string;
  requests: WireRequestRecord[];
  close: () => Promise<void>;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export function startModelWireStub(opts: ModelWireStubOptions = {}): Promise<ModelWireStubHandle> {
  const text = opts.text ?? 'OK';
  const host = opts.host ?? '127.0.0.1';
  const requests: WireRequestRecord[] = [];

  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0] ?? '';
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'GET' && path === '/healthz') {
      json(200, { ok: true });
      return;
    }

    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const isAnthropic = path === '/v1/messages';
      const isOpenAI = path === '/v1/chat/completions';
      if (req.method !== 'POST' || (!isAnthropic && !isOpenAI)) {
        json(404, { error: 'not_found' });
        return;
      }

      let body: { model?: unknown; max_tokens?: unknown } = {};
      try {
        body = JSON.parse(raw || '{}') as typeof body;
      } catch {
        body = {};
      }

      const bearer = typeof req.headers.authorization === 'string' ? req.headers.authorization.replace(/^Bearer\s+/i, '') : '';
      const presented = isAnthropic ? String(req.headers['x-api-key'] ?? '') : bearer;
      let auth: WireRequestRecord['auth'];
      if (!presented) auth = 'missing';
      else if (opts.expectedKeySha256 === undefined || sha256(presented) === opts.expectedKeySha256) auth = 'ok';
      else auth = 'mismatch';

      const model = typeof body.model === 'string' ? body.model : undefined;
      const maxTokens = typeof body.max_tokens === 'number' ? body.max_tokens : undefined;
      requests.push({ path, auth, model, maxTokens });
      if (process.env.STUB_LOG === '1') console.log(`[model-wire-stub] POST ${path} auth=${auth} model=${model ?? ''}`);

      const respond = (status: number, payload: unknown): void => {
        if (opts.delayMs && opts.delayMs > 0) setTimeout(() => json(status, payload), opts.delayMs);
        else json(status, payload);
      };

      if (auth !== 'ok') {
        respond(401, isAnthropic
          ? { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }
          : { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } });
        return;
      }

      if (isAnthropic) {
        respond(200, {
          id: 'msg_stub', type: 'message', role: 'assistant', model: model ?? 'stub',
          content: [{ type: 'text', text }], stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 2 },
        });
      } else {
        respond(200, {
          id: 'chatcmpl-stub', object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        });
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(opts.port ?? 0, host, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`,
        requests,
        close: () => new Promise((r) => {
          server.closeAllConnections();
          server.close(() => r());
        }),
      });
    });
  });
}
