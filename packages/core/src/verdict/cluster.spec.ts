import { describe, test, expect } from 'vitest';
import { LOCAL_CLUSTER_ID, ClusterIdSchema, clusterOf, CLUSTER_HEALTH_STATES, CLUSTER_FAILURE_MESSAGE } from './cluster.js';
import { VerdictSchema } from './verdict.js';
import { vrd0142Fixture } from './__fixtures__/vrd-0142.js';

describe('cluster id', () => {
  test.each(['thaamiru', 'remote-b', 'a', 'a1-b2'])('accepts %s', (id) => expect(ClusterIdSchema.safeParse(id).success).toBe(true));
  test.each(['', 'Thaamiru', '-a', 'a-', 'a_b', 'a.b', 'x'.repeat(33)])('rejects %j', (id) => expect(ClusterIdSchema.safeParse(id).success).toBe(false));
  test('a verdict without cluster belongs to local; an old fixture still parses', () => {
    expect(clusterOf(VerdictSchema.parse(vrd0142Fixture))).toBe(LOCAL_CLUSTER_ID);
    expect(clusterOf({ cluster: 'thaamiru' })).toBe('thaamiru');
  });
  test('VerdictSchema accepts a valid cluster and rejects an invalid one', () => {
    expect(VerdictSchema.parse({ ...vrd0142Fixture, cluster: 'thaamiru' }).cluster).toBe('thaamiru');
    expect(VerdictSchema.safeParse({ ...vrd0142Fixture, cluster: 'Bad Name' }).success).toBe(false);
  });
  test('parsing a verdict without cluster does not add a cluster key', () => {
    expect('cluster' in VerdictSchema.parse(vrd0142Fixture)).toBe(false);
  });
  test('health states are the fixed contract the server and UI share', () => {
    expect(CLUSTER_HEALTH_STATES).toEqual(['local', 'pending', 'unknown', 'reachable', 'unreachable', 'unauthorized', 'forbidden', 'tls-error', 'credential-missing', 'credential-invalid']);
  });
  test('every failing state has one fixed sentence, shared by the orchestrator and the server', () => {
    expect(Object.keys(CLUSTER_FAILURE_MESSAGE).sort()).toEqual(['credential-invalid', 'credential-missing', 'forbidden', 'tls-error', 'unauthorized', 'unreachable']);
    for (const m of Object.values(CLUSTER_FAILURE_MESSAGE)) expect(m).toMatch(/^[A-Z][^\n]{10,200}\.$/);
  });
});
