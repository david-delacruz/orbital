import { describe, test, expect } from 'vitest';
import { ALL_INVESTIGATION_KINDS } from '@orbital/orbit-workloads';
import { ALL_NETWORK_INVESTIGATION_KINDS } from '@orbital/orbit-network';
import { ALL_IDENTITY_INVESTIGATION_KINDS } from '@orbital/orbit-identity';
import { ALL_POSTURE_INVESTIGATION_KINDS } from '@orbital/orbit-posture';
import { WORKLOADS_ORBIT, NETWORK_ORBIT, IDENTITY_ORBIT, POSTURE_ORBIT } from './orbit-registry.js';

describe('WORKLOADS_ORBIT', () => {
  test('exposes kind "workloads" and all 4 investigation kinds', () => {
    expect(WORKLOADS_ORBIT.kind).toBe('workloads');
    expect(WORKLOADS_ORBIT.investigationKinds).toEqual(ALL_INVESTIGATION_KINDS);
  });
});

describe('NETWORK_ORBIT', () => {
  test('exposes kind "network" and all network investigation kinds', () => {
    expect(NETWORK_ORBIT.kind).toBe('network');
    expect(NETWORK_ORBIT.investigationKinds).toEqual(ALL_NETWORK_INVESTIGATION_KINDS);
  });
});

describe('IDENTITY_ORBIT', () => {
  test('exposes kind "identity" and all identity investigation kinds', () => {
    expect(IDENTITY_ORBIT.kind).toBe('identity');
    expect(IDENTITY_ORBIT.investigationKinds).toEqual(ALL_IDENTITY_INVESTIGATION_KINDS);
  });
});

describe('POSTURE_ORBIT', () => {
  test('exposes kind "posture" and all posture investigation kinds', () => {
    expect(POSTURE_ORBIT.kind).toBe('posture');
    expect(POSTURE_ORBIT.investigationKinds).toEqual(ALL_POSTURE_INVESTIGATION_KINDS);
  });
});
