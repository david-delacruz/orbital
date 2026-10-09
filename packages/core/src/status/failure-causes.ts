/** Every fixed failure sentence Orbital can record or show, in one closed set.
 *
 *  The orchestrator classifies a failed investigation into one of these (never the matched text:
 *  provider and Kubernetes errors can contain endpoints, names or key fragments), the tick summary
 *  schema only accepts members of ALL_FAILURE_CAUSES, and the server maps them to setup states. So
 *  no cluster or provider text can reach the status API by construction (ADR 0010 D6). */
export const FAILURE_CAUSE = {
  noModelKey: 'no model API key is configured (set models.byo.existingSecret or models.byo.apiKey)',
  modelBilling: 'the model provider account is out of credit (billing)',
  modelCredentials: 'the model provider rejected the credentials',
  modelRateLimited: 'the model provider rate-limited the request',
  modelUnreachable: 'the model endpoint is unreachable',
  modelOutputTruncated: 'the model output was cut off at max_tokens',
  modelOutputEmpty: 'the model returned no text, so there was no JSON answer to read',
  modelOutputNotJson: 'the model answered, but not with the JSON object that was asked for',
  modelOutputWrongShape: 'the model returned JSON, but not in the shape that was asked for',
  dailyCap: 'the daily spend cap was reached; investigations resume at 00:00 UTC',
  kubeUnreachable: 'the Kubernetes API server is unreachable (check network.kubernetesServiceCIDR)',
  kubeUnauthorized: "the Kubernetes API rejected Orbital's service account token",
  kubeReadFailed: 'a Kubernetes API read failed',
} as const;

/** The verb and resource each read tool needs, used to say exactly what RBAC denied. */
export const KUBE_TOOL_ACCESS = {
  list_pods: 'list pods', list_deployments: 'list deployments', list_events: 'list events',
  read_pod_logs: 'get pods/log', list_role_bindings: 'list rolebindings',
  list_cluster_role_bindings: 'list clusterrolebindings', list_roles: 'list roles',
  list_cluster_roles: 'list clusterroles', list_network_policies: 'list networkpolicies',
  list_services: 'list services',
} as const;

export function isKubeToolName(name: string): name is keyof typeof KUBE_TOOL_ACCESS {
  return Object.prototype.hasOwnProperty.call(KUBE_TOOL_ACCESS, name);
}

export function kubeDeniedCause(tool: string): string {
  return isKubeToolName(tool)
    ? `the Kubernetes API denied ${KUBE_TOOL_ACCESS[tool]} (RBAC)`
    : 'the Kubernetes API denied a read (RBAC)';
}

/** Typed as a non-empty tuple so it can feed `z.enum`. */
export const ALL_FAILURE_CAUSES: readonly [string, ...string[]] = [
  FAILURE_CAUSE.noModelKey,
  ...Object.values(FAILURE_CAUSE).filter((c) => c !== FAILURE_CAUSE.noModelKey),
  ...Object.keys(KUBE_TOOL_ACCESS).map(kubeDeniedCause),
  kubeDeniedCause(''),
];
