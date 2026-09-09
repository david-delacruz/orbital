import { describe, test, expect } from 'vitest';
import { ALL_INVESTIGATION_KINDS } from '@orbital/orbit-workloads';
import { WORKLOADS_ORBIT } from './orbit-registry.js';

describe('WORKLOADS_ORBIT', () => {
  test('exposes kind "workloads" and all 4 investigation kinds', () => {
    expect(WORKLOADS_ORBIT.kind).toBe('workloads');
    expect(WORKLOADS_ORBIT.investigationKinds).toEqual(ALL_INVESTIGATION_KINDS);
  });
});
