import { describe, test, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadPolicyArtifact, optionalNumericEnv } from './load-config.js';
import { WORKLOADS_POLICY } from '@orbital/orbit-workloads';

describe('loadPolicyArtifact', () => {
  const tmpFiles: string[] = [];
  afterEach(() => { for (const f of tmpFiles) fs.rmSync(f, { force: true }); });

  test('returns WORKLOADS_POLICY when the path is unset', () => {
    expect(loadPolicyArtifact(undefined)).toEqual(WORKLOADS_POLICY);
  });

  test('returns WORKLOADS_POLICY when the file contains an empty object (unconfigured values.yaml default)', () => {
    const p = path.join(os.tmpdir(), `orbital-policy-${Date.now()}.json`);
    tmpFiles.push(p);
    fs.writeFileSync(p, '{}');
    expect(loadPolicyArtifact(p)).toEqual(WORKLOADS_POLICY);
  });

  test('returns the parsed PolicyArtifact when the file has real content', () => {
    const p = path.join(os.tmpdir(), `orbital-policy-${Date.now()}.json`);
    tmpFiles.push(p);
    const override = { ...WORKLOADS_POLICY, metadata: { ...WORKLOADS_POLICY.metadata, version: '9.9.9' } };
    fs.writeFileSync(p, JSON.stringify(override));
    expect(loadPolicyArtifact(p)?.metadata?.version).toBe('9.9.9');
  });

  test('falls back to WORKLOADS_POLICY and logs a warning when the path does not exist', () => {
    expect(loadPolicyArtifact('/does/not/exist.json')).toEqual(WORKLOADS_POLICY);
  });

  test('throws at load time when the file is valid JSON but has a missing/wrong-typed threats key', () => {
    const p = path.join(os.tmpdir(), `orbital-policy-bad-shape-${Date.now()}.json`);
    tmpFiles.push(p);
    fs.writeFileSync(p, JSON.stringify({ metadata: { name: 'bad' }, threats: 'not-an-array' }));
    expect(() => loadPolicyArtifact(p)).toThrow();
  });
});

describe('optionalNumericEnv', () => {
  const ENV_VAR = 'ORBITAL_TEST_NUMERIC_ENV_VAR';
  afterEach(() => { delete process.env[ENV_VAR]; });

  test('returns the parsed number when the env var is a valid numeric string', () => {
    process.env[ENV_VAR] = '15000';
    expect(optionalNumericEnv(ENV_VAR, 60_000)).toBe(15000);
  });

  test('returns the default value when the env var is unset', () => {
    expect(optionalNumericEnv(ENV_VAR, 60_000)).toBe(60_000);
  });

  test('returns undefined when the env var is unset and no default is given', () => {
    expect(optionalNumericEnv(ENV_VAR)).toBeUndefined();
  });

  test('throws a clear error when the env var is set to a non-numeric value', () => {
    process.env[ENV_VAR] = 'not-a-number';
    expect(() => optionalNumericEnv(ENV_VAR, 60_000)).toThrow(
      'invalid numeric env var: ORBITAL_TEST_NUMERIC_ENV_VAR="not-a-number"',
    );
  });
});
