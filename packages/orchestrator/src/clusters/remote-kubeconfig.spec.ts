import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { CredentialError, TokenFileAuthenticator, type RemoteClusterConfig } from '@orbital/core';
import { buildRemoteKubeConfig } from './remote-kubeconfig.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbital-remote-kc-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

const config = (over: Partial<RemoteClusterConfig> = {}): RemoteClusterConfig => ({
  name: 'remote-b', displayName: 'remote-b', server: 'https://172.18.0.3:6443', credentialsDir: dir,
  namespaces: ['orbital-evals'], scheduleOffsetMs: 0, maxUsdPerDay: 1, probeTimeoutMs: 5000, backoffMaxMs: 3600000, ...over,
});

// Fake credential material only: the "token" is a made-up dotted string and the "CA" is PEM-shaped text that is
// only read into opts.ca here, never parsed.
const FAKE_TOKEN = 'fake.header.fake-signature';
const FAKE_PEM = '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n';

describe('buildRemoteKubeConfig', () => {
  test('pins the CA, never skips TLS verification, and uses only the Orbital token-file provider', () => {
    const kc = buildRemoteKubeConfig(config({ tlsServerName: 'kubernetes' }));
    const cluster = kc.getCurrentCluster()!;
    expect(cluster.server).toBe('https://172.18.0.3:6443');
    expect(cluster.skipTLSVerify).toBe(false);
    expect(cluster.caFile).toBe(`${dir}/ca.crt`);
    expect(cluster.tlsServerName).toBe('kubernetes');
    expect(kc.getClusters()).toHaveLength(1);
    expect(kc.getUsers()).toHaveLength(1);
    const user = kc.getCurrentUser()!;
    expect(user.authProvider?.name).toBe('orbital-token-file');
    expect(user.token).toBeUndefined();
    expect(user.exec).toBeUndefined();
    expect(user.certFile ?? user.certData ?? user.keyFile ?? user.keyData).toBeUndefined();
  });

  test('never loads the in-cluster ServiceAccount or a kubeconfig file', () => {
    const loadFromDefault = vi.spyOn(KubeConfig.prototype, 'loadFromDefault');
    const loadFromFile = vi.spyOn(KubeConfig.prototype, 'loadFromFile');
    buildRemoteKubeConfig(config());
    expect(loadFromDefault).not.toHaveBeenCalled();
    expect(loadFromFile).not.toHaveBeenCalled();
  });

  test('each cluster gets its own KubeConfig instance', () => {
    expect(buildRemoteKubeConfig(config())).not.toBe(buildRemoteKubeConfig(config()));
  });

  test('authenticates through the public applyToHTTPSOptions: bearer token trimmed, CA pinned, TLS never disabled', async () => {
    fs.writeFileSync(path.join(dir, 'token'), `${FAKE_TOKEN}\n`);
    fs.writeFileSync(path.join(dir, 'ca.crt'), FAKE_PEM);
    const kc = buildRemoteKubeConfig(config());
    const opts: { headers?: Record<string, string>; ca?: unknown; rejectUnauthorized?: boolean } = { headers: {} };
    await kc.applyToHTTPSOptions(opts as never);
    expect(opts.headers!.Authorization).toBe(`Bearer ${FAKE_TOKEN}`);
    expect(Buffer.isBuffer(opts.ca)).toBe(true);
    expect((opts.ca as Buffer).toString()).toBe(FAKE_PEM);
    expect(opts.rejectUnauthorized).toBe(true); // explicit, so the pinned CA does not depend on NODE_TLS_REJECT_UNAUTHORIZED (review MUST 2)
  });

  test('a missing token file rejects with a credential-missing CredentialError that names no path', async () => {
    fs.writeFileSync(path.join(dir, 'ca.crt'), FAKE_PEM);
    const kc = buildRemoteKubeConfig(config());
    const err = await kc.applyToHTTPSOptions({ headers: {} } as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CredentialError);
    expect((err as CredentialError).state).toBe('credential-missing');
    expect(String((err as Error).message)).not.toContain(dir);
  });

  test('a rotated token is picked up without rebuilding the config (injected clock)', async () => {
    fs.writeFileSync(path.join(dir, 'token'), 'old.token');
    fs.writeFileSync(path.join(dir, 'ca.crt'), FAKE_PEM);
    let now = 0;
    const kc = buildRemoteKubeConfig(config(), new TokenFileAuthenticator(() => now));
    const header = async () => {
      const opts: { headers?: Record<string, string> } = { headers: {} };
      await kc.applyToHTTPSOptions(opts as never);
      return opts.headers!.Authorization;
    };
    expect(await header()).toBe('Bearer old.token');
    fs.writeFileSync(path.join(dir, 'token'), 'new.token');
    now += 60_001;
    expect(await header()).toBe('Bearer new.token');
  });
});
