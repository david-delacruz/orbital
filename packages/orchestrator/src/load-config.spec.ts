import { describe, test, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadPolicyArtifact } from './load-config.js';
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
});
