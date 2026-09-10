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
