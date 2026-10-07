import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { CoreV1Api } from '@kubernetes/client-node';
import type { RemoteClusterConfig } from '@orbital/core';
import { ClusterGate } from './cluster-gate.js';
import { buildRemoteKubeConfig } from './remote-kubeconfig.js';

// End-to-end proof of the remote credential path against a REAL TLS server on localhost: the CA is pinned, the
// token is sent as a bearer header, a server certificate that does not chain to the pinned CA is refused, and
// every failure lands in the right cluster state. All credentials are made up; nothing leaves the machine.

function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const FAKE_TOKEN = 'fake.remote.token-for-tests';

describe.skipIf(!hasOpenssl())('remote credential path against a real TLS server', () => {
  let dir: string;
  let good: { cert: string; key: string };
  let other: { cert: string };
  let namesOnly: { cert: string; key: string };
  const servers: https.Server[] = [];
  let seenAuth: Array<string | undefined> = [];
  let respond: (res: import('node:http').ServerResponse) => void;

  function makeCert(name: string, san: string): { cert: string; key: string } {
    const conf = path.join(dir, `${name}.cnf`);
    fs.writeFileSync(conf, [
      '[req]', 'distinguished_name=dn', 'x509_extensions=ext', 'prompt=no', '[dn]', `CN=${name}`,
      '[ext]', `subjectAltName=${san}`, 'basicConstraints=critical,CA:TRUE',
    ].join('\n'));
    const cert = path.join(dir, `${name}.crt`);
    const key = path.join(dir, `${name}.key`);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-config', conf], { stdio: 'ignore' });
    return { cert, key };
  }

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-remote-tls-'));
    good = makeCert('good', 'IP:127.0.0.1,DNS:kubernetes');
    other = makeCert('other', 'IP:127.0.0.1,DNS:kubernetes');
    namesOnly = makeCert('names-only', 'DNS:kubernetes');
  });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
    seenAuth = [];
    vi.restoreAllMocks();
  });

  async function serve(certs: { cert: string; key: string }): Promise<number> {
    const server = https.createServer({ cert: fs.readFileSync(certs.cert), key: fs.readFileSync(certs.key) }, (req, res) => {
      seenAuth.push(req.headers.authorization);
      respond(res);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  }
  const ok = (res: import('node:http').ServerResponse) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ kind: 'PodList', apiVersion: 'v1', metadata: {}, items: [] }));
  };
  const status = (code: number) => (res: import('node:http').ServerResponse) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ kind: 'Status', apiVersion: 'v1', status: 'Failure', code, reason: 'x', message: 'x' }));
  };

  function credentials(opts: { ca?: string; token?: string | null }): string {
    const creds = fs.mkdtempSync(path.join(dir, 'creds-'));
    if (opts.ca) fs.copyFileSync(opts.ca, path.join(creds, 'ca.crt'));
    if (opts.token !== null) fs.writeFileSync(path.join(creds, 'token'), `${opts.token ?? FAKE_TOKEN}\n`);
    return creds;
  }
  const config = (port: number, credentialsDir: string, over: Partial<RemoteClusterConfig> = {}): RemoteClusterConfig => ({
    name: 'remote-b', displayName: 'remote-b', server: `https://127.0.0.1:${port}`, credentialsDir, namespaces: ['orbital-evals'],
    scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3_600_000, ...over,
  });
  const gateFor = (cfg: RemoteClusterConfig): ClusterGate => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const core = buildRemoteKubeConfig(cfg).makeApiClient(CoreV1Api);
    return new ClusterGate({
      cluster: cfg, probe: () => core.listNamespacedPod({ namespace: cfg.namespaces[0]!, limit: 1 }).then(() => undefined),
      readExpiry: () => null, onTransition: async () => {},
    });
  };

  test('a valid CA and token: the probe succeeds and the server sees exactly the bearer token', async () => {
    respond = ok;
    const port = await serve(good);
    const gate = gateFor(config(port, credentials({ ca: good.cert })));
    expect(await gate.ready()).toBe(true);
    expect(gate.health().state).toBe('reachable');
    expect(seenAuth).toEqual([`Bearer ${FAKE_TOKEN}`]);
  });

  test('a certificate that does not chain to the pinned CA is refused: tls-error, and the token is never sent', async () => {
    respond = ok;
    const port = await serve(good);
    const gate = gateFor(config(port, credentials({ ca: other.cert })));
    expect(await gate.ready()).toBe(false);
    expect(gate.health().state).toBe('tls-error');
    expect(seenAuth).toEqual([]);
  });

  test('Fable review MUST 2: pinning does not depend on NODE_TLS_REJECT_UNAUTHORIZED; set to 0 at runtime, a wrong CA is still refused and a valid one still works', async () => {
    const prev = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      respond = ok;
      const port = await serve(good);
      const wrong = gateFor(config(port, credentials({ ca: other.cert })));
      expect(await wrong.ready()).toBe(false);
      expect(wrong.health().state).toBe('tls-error');
      expect(seenAuth).toEqual([]); // the token never reached an unverified server
      const right = gateFor(config(port, credentials({ ca: good.cert })));
      expect(await right.ready()).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prev;
    }
  });

  test('a server address that is not in the certificate is tls-error, and tlsServerName fixes it', async () => {
    respond = ok;
    const port = await serve(namesOnly);
    const creds = credentials({ ca: namesOnly.cert });
    const bad = gateFor(config(port, creds));
    expect(await bad.ready()).toBe(false);
    expect(bad.health().state).toBe('tls-error');
    const fixed = gateFor(config(port, creds, { tlsServerName: 'kubernetes' }));
    expect(await fixed.ready()).toBe(true);
  });

  test('401 is unauthorized and 403 is forbidden', async () => {
    respond = status(401);
    const port401 = await serve(good);
    const g401 = gateFor(config(port401, credentials({ ca: good.cert })));
    expect(await g401.ready()).toBe(false);
    expect(g401.health().state).toBe('unauthorized');
    respond = status(403);
    const port403 = await serve(good);
    const g403 = gateFor(config(port403, credentials({ ca: good.cert })));
    expect(await g403.ready()).toBe(false);
    expect(g403.health().state).toBe('forbidden');
  });

  test('no token file, an empty one, and no ca.crt are credential-missing; a malformed token is credential-invalid; none reaches the server', async () => {
    respond = ok;
    const port = await serve(good);
    const states: string[] = [];
    for (const creds of [
      credentials({ ca: good.cert, token: null }),
      credentials({ ca: good.cert, token: '' }),
      credentials({ token: undefined }),
      credentials({ ca: good.cert, token: 'bad token with spaces' }),
    ]) {
      const gate = gateFor(config(port, creds));
      await gate.ready();
      states.push(gate.health().state);
    }
    expect(states).toEqual(['credential-missing', 'credential-missing', 'credential-missing', 'credential-invalid']);
    expect(seenAuth).toEqual([]);
  });

  test('nothing listening: unreachable', async () => {
    respond = ok;
    const port = await serve(good);
    servers.splice(0).forEach((s) => s.close());
    await new Promise((r) => setTimeout(r, 50));
    const gate = gateFor(config(port, credentials({ ca: good.cert })));
    expect(await gate.ready()).toBe(false);
    expect(gate.health().state).toBe('unreachable');
  });

  test('the token never appears in the health record or in anything the gate logged', async () => {
    respond = status(401);
    const port = await serve(good);
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a) => { logs.push(a.map(String).join(' ')); });
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.map(String).join(' ')); });
    const cfg = config(port, credentials({ ca: good.cert }));
    const core = buildRemoteKubeConfig(cfg).makeApiClient(CoreV1Api);
    const gate = new ClusterGate({
      cluster: cfg, probe: () => core.listNamespacedPod({ namespace: 'orbital-evals', limit: 1 }).then(() => undefined),
      readExpiry: () => null, onTransition: async () => {},
    });
    await gate.ready();
    expect(JSON.stringify(gate.health())).not.toContain(FAKE_TOKEN);
    expect(logs.join('\n')).not.toContain(FAKE_TOKEN);
    expect(logs.join('\n')).not.toContain(cfg.credentialsDir);
  });
});
