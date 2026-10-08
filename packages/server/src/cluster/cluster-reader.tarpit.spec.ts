import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import * as tls from 'node:tls';
import type { RemoteClusterConfig } from '@orbital/core';
import { createClusterApis, KubeClusterReader, RemoteReadTimeoutError } from './cluster-reader.js';
import { ClusterReaderRegistry } from './cluster-reader-registry.js';
import { buildRemoteKubeConfig } from './remote-kubeconfig.js';

/** Real sockets, real TLS, the real client-node stack: a throwaway openssl certificate for 127.0.0.1, a FAKE
 *  token in a temp file, and two hostile "API servers" that never answer a request. Nothing leaves the machine. */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-tarpit-'));
const credDir = path.join(dir, 'creds');
let tlsServer: tls.Server;
let rawServer: net.Server;
let tlsPort = 0;
let rawPort = 0;
const tlsSockets: net.Socket[] = [];
const rawSockets: net.Socket[] = [];

const cfg = (port: number, over: Partial<RemoteClusterConfig> = {}): RemoteClusterConfig => ({
  name: 'remote-b', displayName: 'remote-b', server: `https://127.0.0.1:${port}`, credentialsDir: credDir,
  namespaces: ['apps'], scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 400, backoffMaxMs: 3600000, ...over,
});

const listen = (server: net.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)));
const closed = (s: net.Socket) => new Promise<void>((resolve) => { if (s.destroyed) resolve(); else s.once('close', () => resolve()); });
async function settle(sockets: net.Socket[], ms = 2000) {
  await Promise.race([Promise.all(sockets.map(closed)), new Promise((r) => setTimeout(r, ms))]);
}

beforeAll(async () => {
  fs.mkdirSync(credDir, { recursive: true, mode: 0o700 });
  const key = path.join(dir, 'key.pem');
  const crt = path.join(credDir, 'ca.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '1',
    '-subj', '/CN=tarpit', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(credDir, 'token'), 'fake.token.value');
  tlsServer = tls.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) }, (socket) => {
    tlsSockets.push(socket);
    socket.on('error', () => {});
    socket.on('data', () => {}); // reads the request, never answers
  });
  rawServer = net.createServer((socket) => {
    rawSockets.push(socket);
    socket.on('error', () => {});
    socket.on('data', () => {}); // accepts TCP, never speaks TLS
  });
  tlsPort = await listen(tlsServer);
  rawPort = await listen(rawServer);
});

afterAll(() => {
  for (const s of [...tlsSockets, ...rawSockets]) s.destroy();
  tlsServer.close();
  rawServer.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a hostile API server that never answers (unauthenticated /api/resources?cluster=, /api/verdicts/:id/live)', () => {
  test('TLS completes but no HTTP answer: inventory fails at the probe timeout and the socket is really closed', async () => {
    const registry = new ClusterReaderRegistry({} as never, [cfg(tlsPort)]);
    const started = Date.now();
    await expect(registry.reader('remote-b').inventory('apps')).rejects.toBeInstanceOf(RemoteReadTimeoutError);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(350);
    expect(took).toBeLessThan(2500);
    expect(tlsSockets.length).toBeGreaterThan(0);
    await settle(tlsSockets);
    expect(tlsSockets.every((s) => s.destroyed)).toBe(true); // the abort reached the socket, not only the caller
  });

  test('TCP accepted but no TLS handshake: bounded the same way', async () => {
    const registry = new ClusterReaderRegistry({} as never, [cfg(rawPort)]);
    const started = Date.now();
    await expect(registry.reader('remote-b').inventory('apps')).rejects.toBeInstanceOf(RemoteReadTimeoutError);
    expect(Date.now() - started).toBeLessThan(2500);
    // The aborted handshake keeps its socket until undici's own 10 s connect timeout (client-node builds a fresh
    // agent per request): that is why a timed-out request keeps its slot (see "holdAfterTimeoutMs"). Not awaited here.
    expect(rawSockets.length).toBeGreaterThan(0);
  });

  test('observe (verdicts/:id/live) answers within the timeout with the fixed state instead of hanging', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const registry = new ClusterReaderRegistry({} as never, [cfg(tlsPort)]);
    const started = Date.now();
    const r = await registry.reader('remote-b').observe('k8s://apps/pods/p-1', {});
    expect(Date.now() - started).toBeLessThan(2500);
    expect(r).toEqual({ ref: 'k8s://apps/pods/p-1', state: 'error', facts: ['The remote cluster did not answer in time.'], drift: [] });
  });

  test('a flood of requests never opens more than the per-cluster cap of connections', async () => {
    await settle(tlsSockets); // connections opened by the earlier tests are closed before counting
    await new Promise((r) => setTimeout(r, 200));
    const before = tlsSockets.length;
    const reader = new KubeClusterReader(createClusterApis(buildRemoteKubeConfig(cfg(tlsPort))), {
      scope: async () => ({ mode: 'list', namespaces: ['apps'] }),
      inScope: async () => true,
    }, 'remote-b', { timeoutMs: 400, maxInFlight: 4 });
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => reader.inventory('apps')));
    expect(results.every((r) => r.status === 'rejected' && r.reason instanceof RemoteReadTimeoutError)).toBe(true);
    expect(tlsSockets.length - before).toBeLessThanOrEqual(4);
  });
});
