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

export async function investigateExternallyExposedService(ctx: InvestigationContext): Promise<Verdict | null> {
  // Fixed, hardcoded tool-call sequence — depends only on ctx.namespace, never on any
  // previously-fetched tool output (P4).
  const { services } = await dispatchAndParse<{ services: ServiceRecord[] }>(
    ctx.registry,
    'list_services',
    { namespace: ctx.namespace },
  );

  const triageResp = await ctx.triageClient.chat({ messages: buildTriagePrompt({ services }) });
  const triageText = triageResp.content.find((c) => c.type === 'text')?.text ?? '{}';
  const triage = TriageFindingSchema.parse(parseModelJson(triageText));
  if (!triage.incidentDetected) return null;

  const now = (ctx.now ?? (() => new Date().toISOString()))();
  // Filtered to services whose labels contain orbital.dev/incident-id === triage.subject.
  // incidentId, else [] — never dump the full namespace list into the evidence log.
  const matchingServices = triage.subject.incidentId
    ? services.filter((s) => s.labels?.['orbital.dev/incident-id'] === triage.subject.incidentId)
    : [];
  const evidence = [{
    id: 'E1',
    source: 'Kubernetes Service list',
    timestamp: now,
    rawFields: { services: matchingServices },
    rawEventRef: `k8s://${ctx.namespace}/services/${triage.subject.serviceName ?? 'namespace-wide'}`,
  }];

  // Shared Verdict-construction logic lives in assembleAndAppendVerdict — see its own doc
  // comment (packages/orbit-network/src/investigations/assemble-verdict.ts).
  return assembleAndAppendVerdict(ctx, triage, now, evidence, {
    namespace: triage.subject.namespace,
    owner: triage.subject.serviceName,
  });
}
