{{- define "orbital.fullname" -}}
{{ .Release.Name }}
{{- end -}}

{{- define "orbital.watchNamespace" -}}
{{ .Values.namespace.watch | default .Release.Namespace }}
{{- end -}}

{{/*
Watch scope (docs/decisions/0011-watch-scope-and-namespace-rbac.md). Every watch.* value is read with
dig so a values file from an older release still renders.

orbital.watchAnyInput: "true" when any watch.* value is set (so "nothing configured" is "").
*/}}
{{- define "orbital.watchAnyInput" -}}
{{- $w := .Values.watch | default dict -}}
{{- if or (dig "mode" "" $w) (dig "namespaces" (list) $w) (dig "namespaceSelector" (dict) $w) (dig "exclude" (list) $w) (dig "includeSystemNamespaces" false $w) (dig "includeReleaseNamespace" false $w) -}}true{{- end -}}
{{- end -}}

{{/*
orbital.watchMode -> legacy | list | selector | all. legacy = namespace.watch set (the pre-0011 render,
byte for byte); it cannot be combined with watch.*. An explicit watch.mode must agree with the other inputs.
*/}}
{{- define "orbital.watchMode" -}}
{{- $legacy := dig "watch" "" (.Values.namespace | default dict) -}}
{{- $w := .Values.watch | default dict -}}
{{- $mode := dig "mode" "" $w -}}
{{- $nss := dig "namespaces" (list) $w | default (list) -}}
{{- $sel := dig "namespaceSelector" (dict) $w | default dict -}}
{{- if $legacy -}}
{{- if include "orbital.watchAnyInput" . -}}
{{- fail "namespace.watch (legacy single namespace) cannot be combined with watch.*; use one of them (ADR 0011)." -}}
{{- end -}}
legacy
{{- else if eq $mode "list" -}}
{{- if not $nss -}}{{- fail "watch.mode=list needs watch.namespaces." -}}{{- end -}}
{{- if $sel -}}{{- fail "watch.mode=list cannot be combined with watch.namespaceSelector." -}}{{- end -}}
{{- include "orbital.watchListNoFilters" . -}}
list
{{- else if eq $mode "selector" -}}
{{- if not $sel -}}{{- fail "watch.mode=selector needs watch.namespaceSelector." -}}{{- end -}}
{{- if $nss -}}{{- fail "watch.mode=selector cannot be combined with watch.namespaces." -}}{{- end -}}
selector
{{- else if eq $mode "all" -}}
{{- if or $nss $sel -}}{{- fail "watch.mode=all cannot be combined with watch.namespaces or watch.namespaceSelector." -}}{{- end -}}
all
{{- else if $mode -}}
{{- fail (printf "watch.mode must be one of all, list or selector (got %q)." $mode) -}}
{{- else if and $nss $sel -}}
{{- fail "watch.namespaces and watch.namespaceSelector are mutually exclusive; set only one (or watch.mode)." -}}
{{- else if $nss -}}
{{- include "orbital.watchListNoFilters" . -}}
list
{{- else if $sel -}}
selector
{{- else -}}
all
{{- end -}}
{{- end -}}

{{/* watch.exclude and the include* switches only apply to all and selector; in list mode they would be silently ignored. */}}
{{- define "orbital.watchListNoFilters" -}}
{{- $w := .Values.watch | default dict -}}
{{- if or (dig "exclude" (list) $w) (dig "includeSystemNamespaces" false $w) (dig "includeReleaseNamespace" false $w) -}}
{{- fail "watch.exclude, watch.includeSystemNamespaces and watch.includeReleaseNamespace only apply to all and selector scopes; with watch.namespaces the listed namespaces are exactly what is watched. Remove them, or drop watch.namespaces." -}}
{{- end -}}
{{- end -}}

{{- define "orbital.watchNamespacesCSV" -}}
{{- dig "namespaces" (list) (.Values.watch | default dict) | default (list) | uniq | sortAlpha | join "," -}}
{{- end -}}

{{- define "orbital.watchSelectorCSV" -}}
{{- $sel := dig "namespaceSelector" (dict) (.Values.watch | default dict) | default dict -}}
{{- $pairs := list -}}
{{- range $k := (keys $sel | sortAlpha) -}}
{{- $pairs = append $pairs (printf "%s=%s" $k (index $sel $k)) -}}
{{- end -}}
{{- join "," $pairs -}}
{{- end -}}

{{/*
Namespaces never watched in all/selector mode: the three system namespaces and the release namespace,
unless opted in, plus watch.exclude. Sorted and unique.
*/}}
{{- define "orbital.watchExcludeCSV" -}}
{{- $w := .Values.watch | default dict -}}
{{- $ex := list -}}
{{- if not (dig "includeSystemNamespaces" false $w) -}}
{{- $ex = concat $ex (list "kube-system" "kube-public" "kube-node-lease") -}}
{{- end -}}
{{- if not (dig "includeReleaseNamespace" false $w) -}}
{{- $ex = append $ex .Release.Namespace -}}
{{- end -}}
{{- $ex = concat $ex (dig "exclude" (list) $w | default (list)) -}}
{{- $ex | uniq | sortAlpha | join "," -}}
{{- end -}}

{{/* Scope env for the orchestrator and server containers in every non-legacy mode. Render with nindent. */}}
{{- define "orbital.watchEnv" -}}
{{- $mode := include "orbital.watchMode" . -}}
- { name: ORBITAL_WATCH_MODE, value: {{ $mode | quote }} }
{{- if eq $mode "list" }}
- { name: ORBITAL_WATCH_NAMESPACES, value: {{ include "orbital.watchNamespacesCSV" . | quote }} }
{{- end }}
{{- if eq $mode "selector" }}
- { name: ORBITAL_WATCH_SELECTOR, value: {{ include "orbital.watchSelectorCSV" . | quote }} }
{{- end }}
{{- if or (eq $mode "all") (eq $mode "selector") }}
- { name: ORBITAL_WATCH_EXCLUDE, value: {{ include "orbital.watchExcludeCSV" . | quote }} }
{{- end }}
{{- end -}}

{{/*
No silent privilege widening on upgrade (ADR 0011 D3). When nothing is configured the scope is "all", but a
live release that still has the old default Role orbit-workloads in the release namespace and no scope
ClusterRoleBinding has been watching only that namespace: make the operator choose. lookup is empty under
helm template, --dry-run=client and Argo CD, so those never trip it (helm lint only informs; see ADR 0012). Include once from
clusterrole-scope.yaml.
*/}}
{{- define "orbital.watchScopeValidate" -}}
{{- if and .Release.IsUpgrade (eq (include "orbital.watchMode" .) "all") (not (include "orbital.watchAnyInput" .)) -}}
{{- $roles := lookup "rbac.authorization.k8s.io/v1" "Role" "" "" -}}
{{- $scope := lookup "rbac.authorization.k8s.io/v1" "ClusterRoleBinding" "" (printf "%s-orbit-workloads-scope" .Release.Name) -}}
{{- $old := include "orbital.legacyRoleNamespaces" (dict "roles" $roles "release" .Release.Name) | fromJsonArray -}}
{{- if and $old (not $scope) -}}
{{- $ns := first $old -}}
{{- fail (printf "This release watches only namespace %s (the pre-0011 default or a legacy namespace.watch). The chart default is now every non-system namespace, read through a get/list/watch ClusterRole. Choose explicitly: --set namespace.watch=%s keeps today's scope; --set watch.mode=all widens it (ADR 0011). With --reuse-values, clear a stored namespace.watch with --set-string namespace.watch= (--set namespace.watch=null does not clear it)." $ns $ns) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Namespaces holding this release's namespaced Role orbit-workloads (the legacy single-namespace shape), as a JSON
array, from the result of `lookup Role "" ""` (any namespace, so a namespace.watch other than the release namespace
is found too). Pure; call with (dict "roles" $roles "release" "<name>").
*/}}
{{- define "orbital.legacyRoleNamespaces" -}}
{{- $release := .release -}}
{{- $out := list -}}
{{- range ((.roles | default dict).items | default list) }}
{{- if and (eq .metadata.name "orbit-workloads") (eq (dig "metadata" "labels" "app.kubernetes.io/instance" "" .) $release) }}
{{- $out = append $out .metadata.namespace -}}
{{- end -}}
{{- end -}}
{{- $out | uniq | sortAlpha | toJson -}}
{{- end -}}

{{/*
The orbit-workloads read rules, shared by the namespaced Role (legacy, list) and the scope ClusterRole
(all, selector). Get/list/watch only; no secrets, configmaps or wildcards (ADR 0011 D10). Render with nindent.
*/}}
{{- define "orbital.workloadsRules" -}}
- apiGroups: [""]
  resources: ["pods", "events"]
  verbs: ["get", "list", "watch"]
- apiGroups: [""]
  resources: ["pods/log"]
  verbs: ["get"]
- apiGroups: ["apps"]
  resources: ["deployments"]
  verbs: ["get", "list", "watch"]
- apiGroups: ["rbac.authorization.k8s.io"]
  resources: ["rolebindings"]
  verbs: ["get", "list", "watch"]
- apiGroups: ["networking.k8s.io"]
  resources: ["networkpolicies"]
  verbs: ["get", "list", "watch"]
- apiGroups: [""]
  resources: ["services"]
  verbs: ["get", "list", "watch"]
- apiGroups: ["rbac.authorization.k8s.io"]
  resources: ["roles"]
  verbs: ["get", "list", "watch"]
{{- end -}}

{{/* Namespaced Role/RoleBinding bodies. Call with (dict "root" $ "ns" "<namespace>"); no trailing newline. */}}
{{- define "orbital.workloadsRole" -}}
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: orbit-workloads
  namespace: {{ .ns }}
  labels: {{- include "orbital.labels" .root | nindent 4 }}
rules:
{{- include "orbital.workloadsRules" .root | nindent 2 }}
{{- end -}}

{{- define "orbital.workloadsRoleBinding" -}}
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: orbit-workloads
  namespace: {{ .ns }}
  labels: {{- include "orbital.labels" .root | nindent 4 }}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: orbit-workloads
subjects:
  - kind: ServiceAccount
    name: orbit-workloads
    namespace: {{ .root.Release.Namespace }}
{{- end -}}

{{- define "orbital.remediationRole" -}}
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: orbital-remediation
  namespace: {{ .ns }}
  labels: {{- include "orbital.labels" .root | nindent 4 }}
rules:
  - apiGroups: ["rbac.authorization.k8s.io"]
    resources: ["rolebindings"]
    verbs: ["get", "delete"]
    {{- with (dig "rbac" "resourceNames" (list) .root.Values.remediation) }}
    resourceNames: {{ toJson . }}
    {{- end }}
{{- end -}}

{{- define "orbital.remediationRoleBinding" -}}
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: orbital-remediation
  namespace: {{ .ns }}
  labels: {{- include "orbital.labels" .root | nindent 4 }}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: orbital-remediation
subjects:
  - kind: ServiceAccount
    name: orbital-remediation
    namespace: {{ .root.Release.Namespace }}
{{- end -}}

{{- define "orbital.labels" -}}
app.kubernetes.io/name: orbital
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Pod scheduling constraints (plan P3). Argument: a map that may carry nodeSelector, tolerations and affinity (the chart
root for the orchestrator pod, .Values.remediation for the executor pod). Every key is read with a missing-key-safe
lookup and rendered only when non-empty, so values from a release older than this feature (helm upgrade
--reuse-values) still render and the default render is unchanged. Output is indented 0; callers nindent it.
*/}}
{{- define "orbital.scheduling" -}}
{{- with .nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .affinity }}
affinity: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/*
REM-FIX MEDIUM (recheck of 44fcdb5): heartbeat staleness threshold (whole minutes, for the
orchestrator's exec-type liveness/readiness probes' `find -mmin -N`) derived from
.Values.orchestrator.scheduleIntervalMs -- previously hardcoded to `3`, so an operator raising
the interval well above the 60s default would see the probe fail during entirely normal
operation. Mirrors the ~2.5-3x multiplier packages/server's own STALENESS_MULTIPLIER already
uses for its evidence-log staleness signal; 3x (not 2.5x) preserves this probe's pre-existing
default-install behavior (-mmin -3 at the 60s default). Rounded up and floored at 1 minute since
busybox find (node:22-alpine) only accepts whole-minute -mmin values.
*/}}
{{- define "orbital.heartbeatStaleMinutes" -}}
{{- $minutes := divf (.Values.orchestrator.scheduleIntervalMs | float64) 60000.0 | mulf 3.0 | ceil | int -}}
{{- if lt $minutes 1 -}}1{{- else -}}{{ $minutes }}{{- end -}}
{{- end -}}

{{/*
Model API-key wiring (models.<tier>, tier = "local" | "byo"). Call with (dict "root" $ "tier" "byo").
Mirrors server.auth.existingSecret: an operator-owned Secret wins over the chart-managed one.
*/}}
{{- define "orbital.modelKeySecretName" -}}
{{- $m := index .root.Values.models .tier -}}
{{- if $m.existingSecret -}}{{ $m.existingSecret }}{{- else -}}{{ .root.Release.Name }}-model-keys{{- end -}}
{{- end -}}

{{- define "orbital.modelKeySecretKey" -}}
{{- $m := index .root.Values.models .tier -}}
{{- if $m.existingSecret -}}{{ $m.existingSecretKey | default "api-key" }}{{- else -}}{{ .tier }}-api-key{{- end -}}
{{- end -}}

{{/*
Base64 value for a chart-managed key: a supplied apiKey wins; otherwise keep what the live
Secret already holds (so `helm upgrade` without the key never overwrites it); otherwise "stub".
lookup returns nothing under `helm template` and client-side --dry-run, so those show "stub".
lookup's .data values are already base64 — returned as-is, never re-encoded.
*/}}
{{- define "orbital.modelKeyB64" -}}
{{- $m := index .root.Values.models .tier -}}
{{- $key := printf "%s-api-key" .tier -}}
{{- if $m.apiKey -}}
{{- $m.apiKey | b64enc -}}
{{- else -}}
{{- $live := lookup "v1" "Secret" .root.Release.Namespace (printf "%s-model-keys" .root.Release.Name) -}}
{{- if and $live $live.data (hasKey $live.data $key) -}}
{{- index $live.data $key -}}
{{- else -}}
{{- "stub" | b64enc -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
SaaS model provider wiring. byoProvider is the stored enum, or, when models.byo.provider is empty,
inferred: a baseUrl means openai-compatible (so values files without the key, such as the OVH
LiteLLM install, keep their behaviour), no baseUrl means anthropic (a bare install needs only a key).
*/}}
{{- define "orbital.byoProvider" -}}
{{- if .Values.models.byo.provider -}}{{ .Values.models.byo.provider }}
{{- else if .Values.models.byo.baseUrl -}}openai-compatible
{{- else -}}anthropic
{{- end -}}
{{- end -}}

{{/*
"true" or "". models.byo.networkPolicy.external.mode is a string enum (a string, not a null
tri-state, because Helm 3.16 drops null values before the --reuse-values merge and so cannot revert
them on upgrade): on | off | auto (default). auto = on for provider anthropic/openai with no
baseUrl, off otherwise. dig keeps older values files without the external block rendering. The old
boolean external.enabled is removed; setting it fails (see orbital.byoExternalValidate).
*/}}
{{- define "orbital.byoExternalEgress" -}}
{{- $mode := dig "external" "mode" "auto" .Values.models.byo.networkPolicy | default "auto" -}}
{{- if not (has $mode (list "auto" "on" "off")) -}}
{{- fail (printf "models.byo.networkPolicy.external.mode must be auto, on or off (got %q)." $mode) -}}
{{- end -}}
{{- if eq $mode "on" -}}true
{{- else if eq $mode "auto" -}}
{{- $provider := include "orbital.byoProvider" . -}}
{{- if and (or (eq $provider "anthropic") (eq $provider "openai")) (not .Values.models.byo.baseUrl) -}}true{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Render-time guards for the external egress rule. Include once from networkpolicy.yaml.
*/}}
{{- define "orbital.byoExternalValidate" -}}
{{- $ext := dig "external" (dict) .Values.models.byo.networkPolicy -}}
{{- if hasKey $ext "enabled" -}}
{{- if not (kindIs "invalid" $ext.enabled) -}}
{{- fail "models.byo.networkPolicy.external.enabled was replaced by models.byo.networkPolicy.external.mode (auto|on|off); enabled=true is mode=on, enabled=false is mode=off, and the old null is mode=auto." -}}
{{- end -}}
{{- end -}}
{{- if include "orbital.byoExternalEgress" . -}}
{{- if and (not $ext.cidrs) (not $ext.additionalCIDRs) -}}
{{- fail "models.byo.networkPolicy.external is on but both cidrs and additionalCIDRs are empty: an ipBlock-less rule would allow ALL destinations (private ranges and cloud metadata included). Set external.cidrs (default [0.0.0.0/0], which is rendered with the except list) or external.additionalCIDRs, or set external.mode=off." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
except entries for every 0.0.0.0/0 ipBlock: the configured list plus the API-server CIDR when it is
IPv4 (an IPv6 except under an IPv4 cidr is rejected by the API server). Render with trim | nindent.
*/}}
{{- define "orbital.byoExternalExcept" -}}
{{- range .Values.models.byo.networkPolicy.external.except }}
{{- /* an except equal to its parent cidr would make the policy self-contradicting (rejected by the API server) */}}
{{- if ne . "0.0.0.0/0" }}
- {{ . }}
{{- end }}
{{- end }}
{{- $api := include "orbital.apiServer" . | fromJson -}}
{{- range $api.cidrs }}
{{- if and (contains "." .) (not (contains ":" .)) }}
- {{ . }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
API-server egress detection (ADR 0012), the pure half: from the objects `kubectl get svc,endpointslice,endpoints
kubernetes -n default` returns (any may be empty), the ClusterIP(s) and the real endpoint IPs, each as /32 (IPv4) or
/128 (IPv6), deduplicated and sorted, plus the ports: 443 and 6443 first, then any other endpoint port. Anything that
is not an IP literal is dropped. The Endpoints object is only read when the EndpointSlice had no endpoints. Returns
JSON {"cidrs": [...], "ports": [...]}. Call with (dict "svc" $svc "slice" $slice "eps" $eps).
*/}}
{{- define "orbital.apiServerFromObjects" -}}
{{- $ips := list -}}
{{- $ports := list -}}
{{- $spec := (.svc | default dict).spec | default dict -}}
{{- range ($spec.clusterIPs | default list) }}{{- $ips = append $ips (toString .) -}}{{- end -}}
{{- if and (not $ips) $spec.clusterIP -}}{{- $ips = append $ips (toString $spec.clusterIP) -}}{{- end -}}
{{- $slice := .slice | default dict -}}
{{- range ($slice.endpoints | default list) }}
{{- range (.addresses | default list) }}{{- $ips = append $ips (toString .) -}}{{- end -}}
{{- end -}}
{{- range ($slice.ports | default list) }}{{- if .port }}{{- $ports = append $ports (toString (int .port)) -}}{{- end -}}{{- end -}}
{{- if not $slice.endpoints -}}
{{- range (((.eps | default dict).subsets) | default list) }}
{{- range (.addresses | default list) }}{{- $ips = append $ips (toString .ip) -}}{{- end -}}
{{- range (.ports | default list) }}{{- if .port }}{{- $ports = append $ports (toString (int .port)) -}}{{- end -}}{{- end -}}
{{- end -}}
{{- end -}}
{{- $cidrs := list -}}
{{- range ($ips | uniq | sortAlpha) }}
{{- if regexMatch "^[0-9a-fA-F:.]+$" . }}
{{- if contains ":" . }}{{- $cidrs = append $cidrs (printf "%s/128" .) -}}{{- else }}{{- $cidrs = append $cidrs (printf "%s/32" .) -}}{{- end -}}
{{- end -}}
{{- end -}}
{{- $out := list 443 6443 -}}
{{- range ($ports | uniq | sortAlpha) }}{{- if not (has . (list "443" "6443")) }}{{- $out = append $out (int .) -}}{{- end -}}{{- end -}}
{{- dict "cidrs" $cidrs "ports" $out | toJson -}}
{{- end -}}

{{/* The impure half: the same three reads, made with `lookup` at render time. Empty under helm template, lint,
--dry-run=client and Argo CD. Helm 3.16 returns empty only for NotFound: a forbidden read surfaces as a raw
"error calling lookup" from helm install/upgrade (the user needs read access to default/kubernetes). */}}
{{- define "orbital.apiServerDetect" -}}
{{- $svc := lookup "v1" "Service" "default" "kubernetes" -}}
{{- $slice := lookup "discovery.k8s.io/v1" "EndpointSlice" "default" "kubernetes" -}}
{{- $eps := lookup "v1" "Endpoints" "default" "kubernetes" -}}
{{- include "orbital.apiServerFromObjects" (dict "svc" $svc "slice" $slice "eps" $eps) -}}
{{- end -}}

{{/*
Explicit API-server CIDRs are for the control-plane addresses, not for ranges (ADR 0012 D5). The schema already
enforces the per-family prefix range; this rejects what is valid CIDR syntax but not a control-plane address:
anything broader than /24 (IPv4) or /64 (IPv6) including 0.0.0.0/0 and ::/0, loopback, link-local and cloud
metadata (169.254.0.0/16, fe80::/10), and the unspecified address. Call with (dict "name" "<value path>" "cidr" "<cidr>").
Renders nothing; fails with the fix.
*/}}
{{- define "orbital.cidrRisk" -}}
{{- $parts := splitList "/" .cidr -}}
{{- $addr := lower (first $parts) -}}
{{- $len := int (last $parts) -}}
{{- $v6 := contains ":" $addr -}}
{{- $why := "" -}}
{{- if and $v6 (lt $len 64) }}{{ $why = "an IPv6 range broader than /64" }}
{{- else if and (not $v6) (lt $len 24) }}{{ $why = "an IPv4 range broader than /24 (0.0.0.0/0 and private supernets such as 10.0.0.0/8 included)" }}
{{- else if or (hasPrefix "169.254." $addr) (hasPrefix "fe80:" $addr) (hasPrefix "::ffff:169.254." $addr) }}{{ $why = "a link-local or cloud-metadata address (169.254.0.0/16, fe80::/10)" }}
{{- else if or (hasPrefix "127." $addr) (eq $addr "::1") (hasPrefix "::ffff:127." $addr) }}{{ $why = "a loopback address" }}
{{- else if or (hasPrefix "0." $addr) (eq $addr "::") }}{{ $why = "the unspecified address" }}
{{- end -}}
{{- $why -}}
{{- end -}}

{{- define "orbital.apiServerCIDRGuard" -}}
{{- $why := include "orbital.cidrRisk" . -}}
{{- if $why -}}
{{- fail (printf "%s contains %q, which is %s. The API server rule must list the control-plane /32 (IPv4) or /128 (IPv6) addresses, not a range. List them with: kubectl get endpointslices -n default -l kubernetes.io/service-name=kubernetes -o jsonpath='{.items[*].endpoints[*].addresses[*]}' (plus the ClusterIP from kubectl get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}'). ADR 0012 D5." .name .cidr $why) -}}
{{- end -}}
{{- end -}}

{{/*
Where the NetworkPolicy lets the pods reach the API server (ADR 0012), as JSON
{"source": "legacy|explicit|auto", "cidrs": [...], "ports": [...]}. Precedence:
  1. network.kubernetesServiceCIDR (deprecated single value): used verbatim and alone, exactly as before.
  2. network.apiServer.cidrs: used verbatim.
  3. Detected from the live default/kubernetes Service and EndpointSlice (the ClusterIP and the endpoint IPs, which
     is what Calico and k3s kube-router match after DNAT).
  4. Nothing detectable (helm template, --dry-run=client, Argo CD, or an object that does not exist): fail with the fix.
     helm template/install/upgrade fail; helm lint prints the message as [INFO] Fail and exits 0.
Both 1 and 2 set fails. Reads are made with dig so values from older releases render.
*/}}
{{- define "orbital.apiServer" -}}
{{- $net := .Values.network | default dict -}}
{{- $legacy := ($net.kubernetesServiceCIDR | default "") | toString -}}
{{- $explicit := dig "apiServer" "cidrs" (list) $net | default (list) -}}
{{- if and $legacy $explicit -}}
{{- fail "network.kubernetesServiceCIDR (deprecated) and network.apiServer.cidrs are both set; keep only network.apiServer.cidrs." -}}
{{- end -}}
{{- if $legacy -}}
{{- include "orbital.apiServerCIDRGuard" (dict "name" "network.kubernetesServiceCIDR" "cidr" $legacy) -}}
{{- dict "source" "legacy" "cidrs" (list $legacy) "ports" (list 443 6443) | toJson -}}
{{- else if $explicit -}}
{{- range $explicit }}{{- include "orbital.apiServerCIDRGuard" (dict "name" "network.apiServer.cidrs" "cidr" .) -}}{{- end -}}
{{- dict "source" "explicit" "cidrs" $explicit "ports" (list 443 6443) | toJson -}}
{{- else -}}
{{- $found := include "orbital.apiServerDetect" . | fromJson -}}
{{- if not $found.cidrs -}}
{{- fail "Cannot detect the Kubernetes API server address: helm template, helm lint, --dry-run=client and Argo CD cannot read the cluster, and nothing was found for Service default/kubernetes. Set network.apiServer.cidrs to the ClusterIP and the endpoint IPs, each + /32 (IPv6 /128): kubectl get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}' ; kubectl get endpointslice kubernetes -n default -o jsonpath='{.endpoints[*].addresses[*]}'. Or run helm install/upgrade against the cluster so they are detected (ADR 0012)." -}}
{{- end -}}
{{- dict "source" "auto" "cidrs" $found.cidrs "ports" $found.ports | toJson -}}
{{- end -}}
{{- end -}}

{{/*
Whether to render the CiliumNetworkPolicy for API-server egress (ADR 0012 amendment): prints "true" or nothing.
network.apiServer.ciliumEntities true/false wins; unset or null (a release from before this key, --reuse-values) means
auto: on when the cluster serves cilium.io/v2. Read with dig so a missing network or apiServer map still renders.
*/}}
{{- define "orbital.ciliumApiServer" -}}
{{- $net := .Values.network | default dict -}}
{{- $v := dig "apiServer" "ciliumEntities" nil $net -}}
{{- if kindIs "bool" $v -}}
{{- if $v }}true{{ end -}}
{{- else if .Capabilities.APIVersions.Has "cilium.io/v2" -}}
true
{{- end -}}
{{- end -}}

{{- define "orbital.apiServerCIDRsCSV" -}}
{{- (include "orbital.apiServer" . | fromJson).cidrs | join "," -}}
{{- end -}}

{{- define "orbital.image" -}}
{{- if .Values.image.digest -}}
{{ printf "%s@%s" .Values.image.repository .Values.image.digest }}
{{- else -}}
{{ printf "%s:%s" .Values.image.repository (.Values.image.tag | default .Chart.AppVersion | toString) }}
{{- end -}}
{{- end -}}

{{/*
Remote clusters (ADR 0013). Renders nothing; fails with the fix. The schema already rejected unknown keys (so no
token, kubeconfig or skipTLSVerify can be set), https-only servers, 1-5 explicit namespaces and a required cap.
This adds what a schema cannot express:
  - name "local" is reserved, names are unique, each watch.namespaces entry is listed once. These mirror
    packages/core clusters/cluster-config.ts (which rejects the WHOLE file for a violation, dropping every remote
    cluster silently); scripts/check-chart-render.sh feeds the accepted edge cases to that schema (R-core-parity);
  - networkPolicy.cidr is ONE host (/32 or /128), never loopback, link-local/metadata or unspecified (the same
    risk check as network.apiServer.cidrs). A Tailscale address inside 100.64.0.0/10 is a valid /32 here: the SaaS
    rule's except list keeps 100.64.0.0/10, and this separate rule allows exactly one tailnet host on one port;
  - `server` must be an IP literal (a DNS name would be matched against a /32 it need not resolve to, and the
    policy would silently block the connection); that IP is the rule's CIDR and its port is the server's port;
  - the remote caps sum to less than orchestrator.maxUsdPerDay when that cap is set, so the local cluster keeps a
    reserve.
*/}}
{{- define "orbital.clustersValidate" -}}
{{- $seen := dict -}}
{{- $sum := 0.0 -}}
{{- range $i, $c := .Values.clusters }}
{{- if eq $c.name "local" }}{{ fail "clusters[].name \"local\" is reserved for the cluster Orbital runs in" }}{{ end }}
{{- if hasKey $seen $c.name }}{{ fail (printf "duplicate clusters[].name %q" $c.name) }}{{ end }}
{{- $_ := set $seen $c.name true }}
{{- if ne (len ($c.watch.namespaces | uniq)) (len $c.watch.namespaces) }}{{ fail (printf "clusters[%s].watch.namespaces has a duplicate entry; packages/core rejects the whole clusters.json for it, which would silently drop every remote cluster. List each namespace once." $c.name) }}{{ end }}
{{- $cidr := $c.networkPolicy.cidr }}
{{- if not (or (regexMatch "^([0-9]{1,3}\\.){3}[0-9]{1,3}/32$" $cidr) (regexMatch "^[0-9a-fA-F:]+/128$" $cidr)) }}
{{- fail (printf "clusters[%s].networkPolicy.cidr must be a single host (/32 or /128), got %q" $c.name $cidr) }}
{{- end }}
{{- $why := include "orbital.cidrRisk" (dict "cidr" $cidr) }}
{{- if $why }}{{ fail (printf "clusters[%s].networkPolicy.cidr %q is %s; it must be the remote API server host." $c.name $cidr $why) }}{{ end }}
{{- $host := regexReplaceAll "^https://(\\[[^\\]]+\\]|[^:/]+)(:[0-9]+)?$" $c.server "${1}" | trimAll "[]" | lower }}
{{- $port := "443" }}
{{- if regexMatch ":[0-9]+$" $c.server }}{{ $port = regexFind "[0-9]+$" $c.server }}{{ end }}
{{- $isIP := or (regexMatch "^([0-9]{1,3}\\.){3}[0-9]{1,3}$" $host) (contains ":" $host) }}
{{- if not $isIP }}
{{- fail (printf "clusters[%s].server host %q is a DNS name; use the IP literal of the server (a Tailscale 100.x address is fine, add tlsServerName if the certificate names something else). The egress rule can only allow an IP, so a name that does not resolve to networkPolicy.cidr would be blocked silently." $c.name $host) }}
{{- end }}
{{- if and $isIP (ne (printf "%s/%s" $host (ternary "128" "32" (contains ":" $host))) (lower $cidr)) }}
{{- fail (printf "clusters[%s].server host %q does not match networkPolicy.cidr %q; the egress rule would block the connection. Use that host's /32 (/128 for IPv6)." $c.name $host $cidr) }}
{{- end }}
{{- $policyPort := toString (int (dig "networkPolicy" "port" 6443 $c)) }}
{{- if ne $policyPort $port }}
{{- fail (printf "clusters[%s].networkPolicy.port (%s) must equal the port in server (%s; https defaults to 443). Set both to the API server port." $c.name $policyPort $port) }}
{{- end }}
{{- $sum = addf $sum (float64 $c.maxUsdPerDay) }}
{{- end }}
{{- $global := float64 (.Values.orchestrator.maxUsdPerDay | default 0) }}
{{- if and (gt $global 0.0) (ge $sum $global) }}
{{- fail (printf "the remote clusters' maxUsdPerDay (sum %v) leaves the local cluster no reserve under orchestrator.maxUsdPerDay %v; lower them or raise the global cap" $sum $global) }}
{{- end }}
{{- end -}}

{{/* The non-secret clusters.json the orchestrator and the server read (packages/core clusters/cluster-config.ts).
Exactly the keys that schema accepts; credentials are two files in credentialsDir, never a value. */}}
{{- define "orbital.clustersJson" -}}
{{- $list := list -}}
{{- range .Values.clusters }}
{{- $d := dict "name" .name "displayName" (.displayName | default .name) "server" .server "credentialsDir" (printf "/etc/orbital-clusters/creds/%s" .name) "watch" (dict "namespaces" .watch.namespaces) "scheduleOffsetMs" (.scheduleOffsetMs | default 0) "maxUsdPerDay" .maxUsdPerDay "probeTimeoutMs" (.probeTimeoutMs | default 5000) "backoffMaxMs" (.backoffMaxMs | default 3600000) }}
{{- if .tlsServerName }}{{ $_ := set $d "tlsServerName" .tlsServerName }}{{ end }}
{{- $list = append $list $d }}
{{- end }}
{{- dict "version" 1 "clusters" $list | toJson -}}
{{- end -}}

{{- define "orbital.containerSecurityContext" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
allowPrivilegeEscalation: false
capabilities: { drop: ["ALL"] }
{{- end -}}

{{/*
Control-room access (ADR 0015). Every value is read with dig so a values file from an older release (helm upgrade
--reuse-values) still renders. Fail-closed couplings, no override: an Ingress needs read auth, a host, both
NetworkPolicy selectors (an empty namespaceSelector matches ALL namespaces) and TLS (or an explicit
ingress.tlsTerminatedUpstream=true).
*/}}
{{- define "orbital.readAuthEnabled" -}}
{{- if dig "readAuth" "enabled" false (.Values.server | default dict) -}}true{{- end -}}
{{- end -}}

{{- define "orbital.readAuthBasicSecret" -}}
{{- dig "readAuth" "basic" "existingSecret" "" (.Values.server | default dict) -}}
{{- end -}}

{{- define "orbital.ingressEnabled" -}}
{{- if dig "enabled" false (.Values.ingress | default dict) -}}true{{- end -}}
{{- end -}}

{{- define "orbital.accessValidate" -}}
{{- $ing := .Values.ingress | default dict -}}
{{- if and (include "orbital.readAuthEnabled" .) (not (include "orbital.readAuthBasicSecret" .)) (not (dig "auth" "existingSecret" "" (.Values.server | default dict))) -}}
{{- fail "server.readAuth.enabled=true needs a credential: set server.readAuth.basic.existingSecret (an EXISTING Secret with keys username and password, password at least 16 characters) and/or server.auth.existingSecret (the X-Orbital-Auth token an SSO proxy injects). See docs/control-room-access.md." -}}
{{- end -}}
{{- if include "orbital.ingressEnabled" . -}}
{{- if not (include "orbital.readAuthEnabled" .) -}}
{{- fail "ingress.enabled=true requires server.readAuth.enabled=true: an Ingress must never expose the control room without read auth. See docs/control-room-access.md." -}}
{{- end -}}
{{- if not $ing.host -}}
{{- fail "ingress.enabled=true needs ingress.host (the public hostname)." -}}
{{- end -}}
{{- $np := $ing.networkPolicy | default dict -}}
{{- if not $np.namespaceSelector -}}
{{- fail "ingress.enabled=true needs ingress.networkPolicy.namespaceSelector (labels of the ingress controller's namespace, e.g. kubernetes.io/metadata.name: traefik); an empty selector would match ALL namespaces." -}}
{{- end -}}
{{- if not $np.podSelector -}}
{{- fail "ingress.enabled=true needs ingress.networkPolicy.podSelector (labels of the ingress controller pods, e.g. app.kubernetes.io/name: traefik); only those pods may reach the server port." -}}
{{- end -}}
{{- if and (not $ing.tls) (not $ing.tlsTerminatedUpstream) -}}
{{- fail "ingress.enabled=true needs ingress.tls (Basic credentials over plain HTTP leak). If TLS ends at a load balancer in front of the controller, say so explicitly with ingress.tlsTerminatedUpstream=true." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Named model gateways (ADR 0017). models.gateways.<name> is an endpoint + key an agent can run on
instead of models.byo (models.agents.<agent>.gateway). Names are lower-case [a-z][a-z0-9-]*, so the
env form (upper-case, '-' as '_') never collides. dig/default keep values files without the block
(and --reuse-values from older releases) rendering exactly as before.
*/}}
{{- define "orbital.gatewayEnvName" -}}
{{ . | upper | replace "-" "_" }}
{{- end -}}

{{/* "true" or "" for (dict "gw" $gw): same auto rule as models.byo (on for anthropic/openai without a baseUrl). */}}
{{- define "orbital.gatewayExternalEgress" -}}
{{- $mode := dig "networkPolicy" "external" "mode" "auto" .gw | default "auto" -}}
{{- if eq $mode "on" -}}true
{{- else if eq $mode "auto" -}}
{{- $provider := .gw.provider | default "openai-compatible" -}}
{{- if and (or (eq $provider "anthropic") (eq $provider "openai")) (not .gw.baseUrl) -}}true{{- end -}}
{{- end -}}
{{- end -}}

{{/* Base64 key for a chart-managed gateway key; same rules as orbital.modelKeyB64. (dict "root" $ "name" $name "gw" $gw) */}}
{{- define "orbital.gatewayKeyB64" -}}
{{- $key := printf "gw-%s-api-key" .name -}}
{{- if .gw.apiKey -}}
{{- .gw.apiKey | b64enc -}}
{{- else -}}
{{- $live := lookup "v1" "Secret" .root.Release.Namespace (printf "%s-model-keys" .root.Release.Name) -}}
{{- if and $live $live.data (hasKey $live.data $key) -}}
{{- index $live.data $key -}}
{{- else -}}
{{- "stub" | b64enc -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* Render-time guards for gateways and agent references. Include once from networkpolicy.yaml. */}}
{{- define "orbital.gatewaysValidate" -}}
{{- $gws := .Values.models.gateways | default dict -}}
{{- range $name, $gw := $gws }}
{{- if not (regexMatch "^[a-z][a-z0-9-]{0,30}$" $name) }}
{{- fail (printf "models.gateways.%s: a gateway name must be lower-case letters, digits and '-', starting with a letter (at most 31 characters)." $name) }}
{{- end }}
{{- if has $name (list "byo" "local") }}
{{- fail (printf "models.gateways.%s: the name is reserved (models.byo and models.local are built in)." $name) }}
{{- end }}
{{- $gw = $gw | default dict }}
{{- $provider := $gw.provider | default "openai-compatible" }}
{{- if not (has $provider (list "openai-compatible" "anthropic" "openai")) }}
{{- fail (printf "models.gateways.%s.provider must be openai-compatible, anthropic or openai (got %q)." $name $provider) }}
{{- end }}
{{- if and (eq $provider "openai-compatible") (not $gw.baseUrl) }}
{{- fail (printf "models.gateways.%s.baseUrl is required for provider openai-compatible." $name) }}
{{- end }}
{{- if and (eq $provider "anthropic") $gw.baseUrl }}
{{- fail (printf "models.gateways.%s: provider anthropic takes no baseUrl (the Anthropic client reads one process-wide base URL). For a gateway in front of Anthropic use provider openai-compatible." $name) }}
{{- end }}
{{- if and (eq $provider "anthropic") (eq (include "orbital.byoProvider" $) "anthropic") $.Values.models.byo.baseUrl }}
{{- fail (printf "models.gateways.%s: provider anthropic cannot be combined with models.byo.provider=anthropic plus models.byo.baseUrl (it would be sent to that base URL)." $name) }}
{{- end }}
{{- if and $gw.apiKey $gw.existingSecret }}
{{- fail (printf "models.gateways.%s: set either apiKey or existingSecret, not both (existingSecret %q would win and apiKey would be ignored). Unset one of them." $name $gw.existingSecret) }}
{{- end }}
{{- $np := $gw.networkPolicy | default dict }}
{{- $mode := dig "external" "mode" "auto" $np | default "auto" }}
{{- if not (has $mode (list "auto" "on" "off")) }}
{{- fail (printf "models.gateways.%s.networkPolicy.external.mode must be auto, on or off (got %q)." $name $mode) }}
{{- end }}
{{- $ext := include "orbital.gatewayExternalEgress" (dict "gw" $gw) }}
{{- if and (not $np.podSelector) (not $ext) }}
{{- fail (printf "models.gateways.%s needs an egress path: set networkPolicy.podSelector (+namespaceSelector) for an in-cluster endpoint, or networkPolicy.external.mode=on for an external one (default for provider anthropic/openai without baseUrl)." $name) }}
{{- end }}
{{- if and $np.podSelector (not $np.namespaceSelector) }}
{{- fail (printf "models.gateways.%s.networkPolicy.podSelector is set but namespaceSelector is not — an empty namespaceSelector matches ALL namespaces, not just this one. Set namespaceSelector explicitly." $name) }}
{{- end }}
{{- if $ext }}
{{- $e := dig "external" (dict) $np }}
{{- if and (hasKey $e "cidrs") (not $e.cidrs) (not $e.additionalCIDRs) }}
{{- fail (printf "models.gateways.%s.networkPolicy.external is on but both cidrs and additionalCIDRs are empty: an ipBlock-less rule would allow ALL destinations. Leave cidrs unset (default [0.0.0.0/0] with the models.byo except list) or set additionalCIDRs, or set external.mode=off." $name) }}
{{- end }}
{{- end }}
{{- end }}
{{- range $agent := list "workloads" "network" "identity" "posture" }}
{{- $a := index ($.Values.models.agents | default dict) $agent | default dict }}
{{- if and $a.gateway (ne $a.gateway "byo") }}
{{- if not (hasKey $gws $a.gateway) }}
{{- fail (printf "models.agents.%s.gateway %q is not defined in models.gateways (leave it empty for models.byo)." $agent $a.gateway) }}
{{- end }}
{{- $p := (index $gws $a.gateway | default dict).provider | default "openai-compatible" }}
{{- if and (ne $p "anthropic") (not $a.model) }}
{{- fail (printf "models.agents.%s.model is required when the agent uses gateway %q (provider %s): the global model name may not exist there." $agent $a.gateway $p) }}
{{- end }}
{{- end }}
{{- end }}
{{- end -}}
