import { describe, test, expect, vi } from 'vitest';
import { ToolRegistry } from '@orbital/core';
import { investigateExternallyExposedService } from './externally-exposed-service.js';
import { fakeAuditStore, jsonTool, scriptedClient } from './test-helpers.js';

const services = [{ name: 'web', type: 'NodePort', ports: [{ port: 80, nodePort: 30080, protocol: 'TCP' }] }];

function setup(gate?: { unchanged: (kind: string, data: unknown) => boolean }) {
  const calls: string[] = [];
  const triage = scriptedClient({ triage: { incidentDetected: false, subject: { namespace: 'apps' }, summary: '', supportingEvidenceIds: [], confidence: 0.5 } });
  const chat = vi.spyOn(triage, 'chat');
  const store = fakeAuditStore();
  const ctx = {
    registry: new ToolRegistry([jsonTool('list_services', { services }, calls)]),
    namespace: 'apps', triageClient: triage, verdictClient: scriptedClient({}), store,
    now: () => '2026-10-06T00:00:00.000Z', investigationKind: 'externally-exposed-service', inputGate: gate,
  };
  return { ctx, chat, calls, store };
}

describe('input gate in an investigation', () => {
  test('an unchanged input makes no model call and stores nothing, but still reads the cluster', async () => {
    const { ctx, chat, calls, store } = setup({ unchanged: () => true });
    expect(await investigateExternallyExposedService(ctx)).toBeNull();
    expect(chat).not.toHaveBeenCalled();
    expect(calls).toEqual(['list_services']);
    expect(store.append).not.toHaveBeenCalled();
  });

  test('a changed input goes to the model as before', async () => {
    const { ctx, chat } = setup({ unchanged: () => false });
    await investigateExternallyExposedService(ctx);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  test('the gate is asked about exactly the data the model would be sent, under this investigation\'s name', async () => {
    const seen: Array<[string, unknown]> = [];
    const { ctx } = setup({ unchanged: (kind, data) => (seen.push([kind, data]), false) });
    await investigateExternallyExposedService(ctx);
    expect(seen).toEqual([['externally-exposed-service', { services }]]);
  });

  test('with no gate configured, behaviour is unchanged', async () => {
    const { ctx, chat } = setup(undefined);
    await investigateExternallyExposedService(ctx);
    expect(chat).toHaveBeenCalledTimes(1);
  });
});
