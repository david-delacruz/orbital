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
