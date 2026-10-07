{{- define "orbital.fullname" -}}
{{ .Release.Name }}
{{- end -}}

{{- define "orbital.watchNamespace" -}}
{{ .Values.namespace.watch | default .Release.Namespace }}
{{- end -}}

{{- define "orbital.labels" -}}
app.kubernetes.io/name: orbital
app.kubernetes.io/instance: {{ .Release.Name }}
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
SaaS model provider wiring. byoProvider is the stored enum (default openai-compatible, so values
files without the key, such as the OVH LiteLLM install, keep their behaviour).
*/}}
{{- define "orbital.byoProvider" -}}
{{ .Values.models.byo.provider | default "openai-compatible" }}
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
- {{ . }}
{{- end }}
{{- $svc := .Values.network.kubernetesServiceCIDR | toString -}}
{{- if and (contains "." $svc) (not (contains ":" $svc)) }}
- {{ $svc }}
{{- end }}
{{- end -}}

{{- define "orbital.image" -}}
{{- if .Values.image.digest -}}
{{ printf "%s@%s" .Values.image.repository .Values.image.digest }}
{{- else -}}
{{ printf "%s:%s" .Values.image.repository (.Values.image.tag | default .Chart.AppVersion | toString) }}
{{- end -}}
{{- end -}}

{{- define "orbital.containerSecurityContext" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
allowPrivilegeEscalation: false
capabilities: { drop: ["ALL"] }
{{- end -}}
