import { ALL_FAILURE_CAUSES, type ResourceKey } from '@orbital/core';
import type { SetupState } from './setup-status.js';

/** Every sentence the status API can show, as fixed templates (ADR 0010 D6, PP4).
 *
 *  Placeholders are the only variable parts: `{n}` an integer, `{time}` an ISO timestamp, `{ns}` the
 *  configured namespace, `{cause}` a member of the closed failure-cause set and `{resources}` a
 *  comma-joined list of `<integer> <label>` with labels from RESOURCE_LABEL. Nothing read from the
 *  cluster (names, labels, log lines, event text) can reach a status string. */
export const RESOURCE_LABEL: Record<ResourceKey, string> = {
  pods: 'pods',
  deployments: 'deployments',
  events: 'events',
  rolebindings: 'role bindings',
  clusterrolebindings: 'cluster role bindings',
  roles: 'roles',
  clusterroles: 'cluster roles',
  networkpolicies: 'network policies',
  services: 'services',
};

export const SETUP_COPY: Record<SetupState, { headline: string; detail: string }> = {
  waiting_for_first_scan: {
    headline: 'Waiting for the first scan',
    detail: 'Orbits start 30 s apart after the orchestrator starts. The first results usually arrive within a few minutes.',
  },
  model_not_configured: {
    headline: 'Model not configured',
    detail: 'No model API key is configured. Set models.byo.existingSecret (a Secret with key api-key) or models.byo.apiKey, then run helm upgrade.',
  },
  model_rejected: {
    headline: 'The model provider rejected the credentials',
    detail: 'Check the key in models.byo.existingSecret (or models.byo.apiKey) and that it belongs to models.byo.provider.',
  },
  model_out_of_credit: {
    headline: 'The model provider account is out of credit',
    detail: 'Top up the provider account; investigations resume on the next scan.',
  },
  model_unreachable: {
    headline: 'The model endpoint is unreachable',
    detail: 'Check models.byo.baseUrl and models.local.baseUrl and their networkPolicy (podSelector, or external.mode for a SaaS API).',
  },
  model_rate_limited: {
    headline: 'The model provider is rate-limiting Orbital',
    detail: '{n} of {n} checks did not complete in the last scan.',
  },
  kube_api_unreachable: {
    headline: 'Cannot reach the Kubernetes API',
    detail: "The NetworkPolicy only allows the API server addresses in network.apiServer.cidrs (detected when the chart is installed or upgraded). Run helm upgrade against the cluster to re-detect them, or set network.apiServer.cidrs to the ClusterIP and the endpoint IPs, each + /32 (kubectl get svc kubernetes -n default; kubectl get endpointslice kubernetes -n default).",
  },
  rbac_denied: {
    headline: 'RBAC denied a read',
    detail: '{cause}. Orbital needs get, list and watch in namespace {ns} (Role orbit-workloads) and on the cluster-scoped bindings and roles (ClusterRole orbit-workloads-cluster).',
  },
  daily_cap_reached: {
    headline: 'Spend cap reached',
    detail: 'Investigations are paused until 00:00 UTC ({time}). Raise orchestrator.maxUsdPerDay to resume sooner.',
  },
  stale: {
    headline: 'No report from the orchestrator',
    detail: 'The last scan finished at {time}; the next one is overdue. Check the orchestrator container.',
  },
  investigations_failing: {
    headline: 'Investigations are not completing',
    detail: '{n} of {n} checks did not complete in the last scan and the cause was not recognised. Check the orchestrator log.',
  },
  partially_degraded: {
    headline: 'Some checks did not complete',
    detail: '{n} of {n} checks did not complete in the last scan.',
  },
  nothing_found: {
    headline: 'Nothing needs your attention',
    detail: 'Nothing found after {n} checks by {n} orbits in namespace {ns}: read {resources}. Last checked at {time}.',
  },
  healthy: {
    headline: 'Orbital is investigating',
    detail: '{n} checks in the last scan by {n} orbits.',
  },
};

/** Aggregated multi-namespace ticks name no single namespace, only how many are watched (ADR 0011 D9). */
export const NOTHING_FOUND_MULTI_DETAIL =
  'Nothing found after {n} checks by {n} orbits in the {n} watched namespaces: read {resources}. Last checked at {time}.';
/** Some namespaces were deferred (run limits, or the per-run spend cap: ADR 0011 D-budget-deferral): never claim all were checked. */
export const NOTHING_FOUND_PARTIAL_MULTI_DETAIL =
  'Nothing found yet after {n} checks by {n} orbits: the last scan covered part of the {n} watched namespaces and the rest follow on the next scans. Read {resources}. Last checked at {time}.';
export const NOTHING_FOUND_EMPTY_MULTI_DETAIL =
  'Nothing found after {n} checks by {n} orbits, but the {n} watched namespaces have no objects Orbital can read. If that is unexpected, check watch.namespaces and watch.exclude.';
export const NOTHING_FOUND_NO_NAMESPACES_DETAIL =
  'No namespace matches the watch scope, so there is nothing to check. Review watch.mode, watch.namespaces, watch.namespaceSelector and watch.exclude.';
export const RBAC_DENIED_MULTI_DETAIL =
  '{cause}. Orbital needs get, list and watch in every watched namespace (ClusterRole orbit-workloads-scope, or a Role orbit-workloads in each listed namespace) and on the cluster-scoped bindings and roles (ClusterRole orbit-workloads-cluster).';

export const NOTHING_FOUND_EMPTY_DETAIL =
  'Nothing found after {n} checks by {n} orbits, but namespace {ns} has no objects Orbital can read. If that is unexpected, check namespace.watch.';

/** investigations_failing when every failure carries the recognised "a Kubernetes API read failed" cause. */
export const INVESTIGATIONS_FAILING_KUBE_DETAIL =
  '{n} of {n} checks did not complete in the last scan because a Kubernetes API read failed. Check the orchestrator log for the failing call.';

export type SetupVars = Partial<{ n: number[]; time: string; ns: string; cause: string; resources: string }>;

const PLACEHOLDER = /\{(n|time|ns|cause|resources)\}/g;

/** Substitutes placeholders in order; `n` values are consumed left to right. */
export function fillTemplate(template: string, vars: SetupVars): string {
  const ns = [...(vars.n ?? [])];
  return template.replace(PLACEHOLDER, (_m, name: string) => {
    if (name === 'n') return String(ns.shift() ?? 0);
    return String((vars as Record<string, unknown>)[name] ?? '');
  });
}

export function formatResources(resources: Partial<Record<ResourceKey, number>>): string {
  return (Object.keys(RESOURCE_LABEL) as ResourceKey[])
    .filter((k) => resources[k] !== undefined)
    .map((k) => `${resources[k]} ${RESOURCE_LABEL[k]}`)
    .join(', ');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const PLACEHOLDER_RE: Record<string, string> = {
  n: '\\d+',
  time: '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z',
  ns: '[a-z0-9](?:[-a-z0-9]*[a-z0-9])?',
  cause: `(?:${ALL_FAILURE_CAUSES.map(escapeRe).join('|')})`,
  resources: `\\d+ (?:${Object.values(RESOURCE_LABEL).map(escapeRe).join('|')})(?:, \\d+ (?:${Object.values(RESOURCE_LABEL).map(escapeRe).join('|')}))*`,
};

/** Anchored regex accepting exactly the template with its placeholders filled by fixed-shape values. */
export function templateToRegex(template: string): RegExp {
  let out = '';
  let last = 0;
  for (const m of template.matchAll(PLACEHOLDER)) {
    out += escapeRe(template.slice(last, m.index));
    out += PLACEHOLDER_RE[m[1]!];
    last = m.index + m[0].length;
  }
  out += escapeRe(template.slice(last));
  return new RegExp(`^${out}$`);
}

export const SETUP_TEMPLATES: readonly string[] = [
  ...Object.values(SETUP_COPY).flatMap((c) => [c.headline, c.detail]),
  NOTHING_FOUND_EMPTY_DETAIL,
  NOTHING_FOUND_MULTI_DETAIL,
  NOTHING_FOUND_PARTIAL_MULTI_DETAIL,
  NOTHING_FOUND_EMPTY_MULTI_DETAIL,
  NOTHING_FOUND_NO_NAMESPACES_DETAIL,
  RBAC_DENIED_MULTI_DETAIL,
  INVESTIGATIONS_FAILING_KUBE_DETAIL,
];

export const SETUP_TEMPLATE_REGEXES: readonly RegExp[] = SETUP_TEMPLATES.map(templateToRegex);
