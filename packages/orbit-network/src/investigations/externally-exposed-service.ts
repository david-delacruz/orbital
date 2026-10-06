import type { Verdict } from '@orbital/core';
import { buildTriagePrompt } from '../prompt/build-triage-prompt.js';
import { TriageFindingSchema } from '../model-tier/network-triage-finding-schema.js';
import { parseModelJson } from '@orbital/core';
import { dispatchAndParse } from './dispatch-and-parse.js';
import { assembleAndAppendVerdict } from './assemble-verdict.js';
import type { InvestigationContext } from './types.js';

interface ServiceRecord {
  name?: string;
  namespace?: string;
  labels?: Record<string, string>;
  type?: string;
  ports?: unknown[];
}

const MAX_EVIDENCE_SERVICES = 50;

/** What the verdict's evidence records about services.
 *
 *  Eval harness (`subject.incidentId` set): only the services carrying that label, exactly as
 *  before, so the shared eval namespace's other planted incidents never leak into a verdict.
 *
 *  Real runs: the model never sets `incidentId`, so the old filter produced `[]` and every
 *  Network verdict was stored with an empty evidence snapshot, i.e. a claim like "22 services
 *  exposed" that nobody could check against what the agent actually saw. Now a finding about
 *  one service records that service; a namespace-wide finding records the exposed services
 *  (NodePort/LoadBalancer), plus the true totals so "none" is distinguishable from "not saved".
 *  Only name, type and ports are kept (no labels or annotations), capped at 50. */
function serviceEvidence(
  services: ServiceRecord[],
  subject: { serviceName?: string; incidentId?: string },
): Record<string, unknown> {
  if (subject.incidentId) {
    return { services: services.filter((s) => s.labels?.['orbital.dev/incident-id'] === subject.incidentId) };
  }
  const exposed = services.filter((s) => s.type === 'NodePort' || s.type === 'LoadBalancer');
  const picked = subject.serviceName ? services.filter((s) => s.name === subject.serviceName) : exposed;
  return {
    services: picked.slice(0, MAX_EVIDENCE_SERVICES).map((s) => ({ name: s.name, type: s.type, ports: s.ports })),
    totalServicesInNamespace: services.length,
    exposedServicesInNamespace: exposed.length,
  };
}

export async function investigateExternallyExposedService(ctx: InvestigationContext): Promise<Verdict | null> {
  // Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
  // previously-fetched tool output (P4).
  const { services } = await dispatchAndParse<{ services: ServiceRecord[] }>(
    ctx.registry,
    'list_services',
    { namespace: ctx.namespace },
  );

  // Cost guard: if what was just read is the same as the last input this investigation

  // successfully handled, the model would only reproduce the same answer. Skip it.

  if (ctx.investigationKind && ctx.inputGate?.unchanged(ctx.investigationKind, { services })) return null;

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt({ services }) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(parseModelJson(triageText));
  if (!triage.incidentDetected) return null;

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  const evidence = [{
    id: 'E1',
    source: 'Kubernetes Service list',
    timestamp: now,
    rawFields: serviceEvidence(services, triage.subject),
    rawEventRef: `k8s://${ctx.namespace}/services/${triage.subject.serviceName ?? 'namespace-wide'}`,
  }];

  // Shared Verdict-construction logic lives in assembleAndAppendVerdict — see its own doc
  // comment (packages/orbit-network/src/investigations/assemble-verdict.ts).
  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    namespace: triage.subject.namespace,
    owner: triage.subject.serviceName,
  });
}
