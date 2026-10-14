import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Request, Response } from 'express';
import { ReadAuthMiddleware } from './read-auth.middleware.js';

const PASSWORD = 'correct-horse-battery-staple';
const basic = (pair: string) => `Basic ${Buffer.from(pair).toString('base64')}`;
const ENV_KEYS = ['ORBITAL_READ_AUTH', 'ORBITAL_READ_AUTH_USERNAME', 'ORBITAL_READ_AUTH_PASSWORD', 'ORBITAL_API_AUTH_TOKEN'];

function run(mw: ReadAuthMiddleware, opts: { method?: string; path?: string; headers?: Record<string, unknown> }) {
  const headers = Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method: opts.method ?? 'GET', path: opts.path ?? '/api/verdicts', headers } as unknown as Request;
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = { headers: {} };
  const res = {
    locals: {} as Record<string, unknown>,
    status(code: number) { sent.status = code; return this; },
    setHeader(name: string, value: string) { sent.headers[name.toLowerCase()] = value; return this; },
    json(body: unknown) { sent.body = body; return this; },
  } as unknown as Response;
  const next = vi.fn();
  mw.use(req, res, next);
  return { sent, next, locals: res.locals };
}

describe('ReadAuthMiddleware', () => {
  beforeEach(() => {
    process.env.ORBITAL_READ_AUTH = 'on';
    process.env.ORBITAL_READ_AUTH_USERNAME = 'orbital';
    process.env.ORBITAL_READ_AUTH_PASSWORD = PASSWORD;
  });
  afterEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    vi.restoreAllMocks();
  });

  test('disabled: passes everything through and stamps nothing', () => {
    delete process.env.ORBITAL_READ_AUTH;
    const { next, sent, locals } = run(new ReadAuthMiddleware(), {});
    expect(next).toHaveBeenCalledTimes(1);
    expect(sent.status).toBeUndefined();
    expect(locals.orbitalAuth).toBeUndefined();
  });

  test('valid Basic: next() and stamps orbitalAuth=basic', () => {
    const { next, locals } = run(new ReadAuthMiddleware(), { headers: { Authorization: basic(`orbital:${PASSWORD}`) } });
    expect(next).toHaveBeenCalledTimes(1);
    expect(locals.orbitalAuth).toBe('basic');
  });

  test('valid token: stamps orbitalAuth=token', () => {
    process.env.ORBITAL_API_AUTH_TOKEN = 'proxy-token';
    const { next, locals } = run(new ReadAuthMiddleware(), { headers: { 'X-Orbital-Auth': 'proxy-token' } });
    expect(next).toHaveBeenCalledTimes(1);
    expect(locals.orbitalAuth).toBe('token');
  });

  test('missing credentials: 401, JSON body, Basic challenge, next() not called', () => {
    const { next, sent } = run(new ReadAuthMiddleware(), {});
    expect(next).not.toHaveBeenCalled();
    expect(sent.status).toBe(401);
    expect(sent.body).toEqual({ error: 'unauthorized' });
    expect(sent.headers['www-authenticate']).toBe('Basic realm="Orbital", charset="UTF-8"');
  });

  test('no Basic challenge when only a token is configured', () => {
    delete process.env.ORBITAL_READ_AUTH_USERNAME;
    delete process.env.ORBITAL_READ_AUTH_PASSWORD;
    process.env.ORBITAL_API_AUTH_TOKEN = 'proxy-token';
    const { sent } = run(new ReadAuthMiddleware(), {});
    expect(sent.status).toBe(401);
    expect(sent.headers['www-authenticate']).toBeUndefined();
  });

  test('duplicate Authorization header values (array) are rejected', () => {
    const header = basic(`orbital:${PASSWORD}`);
    const { sent } = run(new ReadAuthMiddleware(), { headers: { Authorization: [header, header] } });
    expect(sent.status).toBe(401);
  });

  test('only the exact /health path (any case, GET/HEAD) is exempt', () => {
    const mw = new ReadAuthMiddleware();
    for (const [method, path] of [['GET', '/health'], ['HEAD', '/health'], ['GET', '/HEALTH']] as const) {
      const { next, locals } = run(mw, { method, path });
      expect(next, `${method} ${path}`).toHaveBeenCalledTimes(1);
      expect(locals.orbitalAuth).toBeUndefined();
    }
    for (const [method, path] of [['GET', '/health/'], ['POST', '/health'], ['GET', '/health/x'], ['GET', '/api/health']] as const) {
      const { sent } = run(mw, { method, path });
      expect(sent.status, `${method} ${path}`).toBe(401);
    }
  });

  test('/health with valid credentials is stamped so the controller can return the full body', () => {
    const { next, locals } = run(new ReadAuthMiddleware(), { path: '/health', headers: { Authorization: basic(`orbital:${PASSWORD}`) } });
    expect(next).toHaveBeenCalledTimes(1);
    expect(locals.orbitalAuth).toBe('basic');
  });

  test('misconfigured (short password): logs one ERROR naming the setting, never the value, and 401s every protected request', () => {
    process.env.ORBITAL_READ_AUTH_PASSWORD = 'short-secret-xx';
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mw = new ReadAuthMiddleware();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = String(errorSpy.mock.calls[0]?.join(' '));
    expect(logged).toContain('ORBITAL_READ_AUTH_PASSWORD');
    expect(logged).not.toContain('short-secret-xx');
    const { sent, next } = run(mw, { headers: { Authorization: basic('orbital:short-secret-xx') } });
    expect(sent.status).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('misconfigured (nothing configured): logs one ERROR and fails closed', () => {
    delete process.env.ORBITAL_READ_AUTH_USERNAME;
    delete process.env.ORBITAL_READ_AUTH_PASSWORD;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mw = new ReadAuthMiddleware();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.join(' '))).toContain('ORBITAL_READ_AUTH_USERNAME');
    expect(run(mw, {}).sent.status).toBe(401);
  });
});
