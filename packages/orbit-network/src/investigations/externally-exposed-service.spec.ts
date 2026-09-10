import { describe, test, expect } from 'vitest';
import { ToolRegistry, VerdictSchema } from '@orbital/core';
import { investigateExternallyExposedService } from './externally-exposed-service.js';
import { fakeAuditStore, jsonTool, errorJsonTool, scriptedClient } from './test-helpers.js';

describe('investigateExternallyExposedService', () => {
  test('P3: flags an incident when a Service has type NodePort', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_services', {
        services: [{
          name: 'checkout-nodeport', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'externally-exposed-service' },
          type: 'NodePort', ports: [{ port: 8080, targetPort: 8080, protocol: 'TCP' }],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', serviceName: 'checkout-nodeport', incidentId: 'externally-exposed-service' },
      summary: 'Service checkout-nodeport has type NodePort, exposing it outside the cluster.',
      supportingEvidenceIds: ['E1'], confidence: 0.9,
    };
    const verdictResponse = {
      whatHappened: 'Service checkout-nodeport is externally exposed via NodePort.', title: 'Externally exposed Service: NodePort',
      severity: 'HIGH', confidenceRationale: 'spec.type is exactly NodePort.',
      checked: [], recommendation: { action: 'Change type to ClusterIP or add an Ingress with auth.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateExternallyExposedService(ctx);

    expect(calls).toEqual(['list_services']);
    expect(() => VerdictSchema.parse(verdict)).not.toThrow();
    expect(verdict.whatHappened).toContain('NodePort');
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals', owner: 'checkout-nodeport' });
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(store.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'verdict.append' }));
  });

  test('P3: flags an incident when a Service has type LoadBalancer', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_services', {
        services: [{
          name: 'checkout-lb', namespace: 'orbital-evals', labels: { 'orbital.dev/incident-id': 'externally-exposed-service' },
          type: 'LoadBalancer', ports: [{ port: 443, targetPort: 8443, protocol: 'TCP' }],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: true,
      subject: { namespace: 'orbital-evals', serviceName: 'checkout-lb', incidentId: 'externally-exposed-service' },
      summary: 'Service checkout-lb has type LoadBalancer, exposing it to the public internet.',
      supportingEvidenceIds: ['E1'], confidence: 0.93,
    };
    const verdictResponse = {
      whatHappened: 'Service checkout-lb is externally exposed via LoadBalancer.', title: 'Externally exposed Service: LoadBalancer',
      severity: 'HIGH', confidenceRationale: 'spec.type is exactly LoadBalancer.',
      checked: [], recommendation: { action: 'Restrict via a NetworkPolicy or move behind an authenticated Ingress.', suggestedManifests: [], blastRadius: 'orbital-evals namespace only.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateExternallyExposedService(ctx);

    expect(calls).toEqual(['list_services']);
    expect(() => VerdictSchema.parse(verdict)).not.toThrow();
    expect(verdict.whatHappened).toContain('LoadBalancer');
    expect(verdict.affectedAsset).toEqual({ namespace: 'orbital-evals', owner: 'checkout-lb' });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('P3: does NOT flag a Service with type ClusterIP', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      jsonTool('list_services', {
        services: [{
          name: 'checkout-internal', namespace: 'orbital-evals', labels: {},
          type: 'ClusterIP', ports: [{ port: 8080, targetPort: 8080, protocol: 'TCP' }],
        }],
      }, calls),
    ]);
    const triageResponse = {
      incidentDetected: false,
      subject: { namespace: 'orbital-evals', serviceName: 'checkout-internal' },
      summary: 'checkout-internal has type ClusterIP; no external exposure found.',
      supportingEvidenceIds: [], confidence: 0.9,
    };
    const verdictResponse = {
      whatHappened: 'No externally-exposed-service condition was found for checkout-internal in this check.', title: 'No external exposure detected',
      severity: 'LOW', confidenceRationale: 'spec.type is ClusterIP, not NodePort or LoadBalancer.',
      checked: [{ claim: 'checkout-internal is externally exposed', reason: 'spec.type is ClusterIP, neither NodePort nor LoadBalancer.', reassuring: true }],
      recommendation: { action: 'No action needed.', suggestedManifests: [], blastRadius: 'none.', reversibility: 'reversible' },
    };
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({ triage: triageResponse }),
      verdictClient: scriptedClient({ verdict: verdictResponse }),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    const verdict = await investigateExternallyExposedService(ctx);

    expect(calls).toEqual(['list_services']);
    expect(() => VerdictSchema.parse(verdict)).not.toThrow();
    expect(verdict.checked).toHaveLength(1);
    expect(verdict.checked[0]).toMatchObject({ reassuring: true });
    // No incidentId on the triage subject → evidence is never populated with the full list.
    expect(verdict.evidence[0]?.rawFields).toEqual({ services: [] });
    expect(store.append).toHaveBeenCalledTimes(1);
  });

  test('throws a clear, attributable error when list_services fails, instead of silently writing a bad verdict', async () => {
    const calls: string[] = [];
    const registry = new ToolRegistry([
      errorJsonTool('list_services', 'namespaces "orbital-evals" is forbidden: User cannot list resource "services"', calls),
    ]);
    const store = fakeAuditStore();
    const ctx = {
      registry, namespace: 'orbital-evals',
      triageClient: scriptedClient({}),
      verdictClient: scriptedClient({}),
      store, now: () => '2026-09-09T12:00:00.000Z',
    };

    await expect(investigateExternallyExposedService(ctx)).rejects.toThrow(
      'list_services failed: namespaces "orbital-evals" is forbidden: User cannot list resource "services"',
    );
    expect(calls).toEqual(['list_services']);
    expect(store.append).not.toHaveBeenCalled();
  });
});
