{{- /*
Throwaway template copied into a copy of the chart by scripts/check-chart-render.sh (scope-upgrade-guard-detect). It
renders orbital.legacyRoleNamespaces, the pure half of the DD3 upgrade guard (ADR 0011), from fixture lists shaped like
`lookup Role "" ""`. `lookup` itself cannot be faked offline; the live path is proven by check-scope-kind.sh. Never shipped.
*/ -}}
{{- define "g.run" -}}
{{- include "orbital.legacyRoleNamespaces" (dict "roles" (fromYaml .) "release" "orbital") -}}
{{- end -}}
apiVersion: v1
kind: ConfigMap
metadata: { name: guard-detect-test }
data:
  release-namespace: {{ include "g.run" "{items: [{metadata: {name: orbit-workloads, namespace: orbital, labels: {app.kubernetes.io/instance: orbital}}}]}" | quote }}
  other-namespace: {{ include "g.run" "{items: [{metadata: {name: orbit-workloads, namespace: apps, labels: {app.kubernetes.io/instance: orbital}}}, {metadata: {name: other, namespace: apps, labels: {app.kubernetes.io/instance: orbital}}}]}" | quote }}
  other-release: {{ include "g.run" "{items: [{metadata: {name: orbit-workloads, namespace: apps, labels: {app.kubernetes.io/instance: someone-else}}}]}" | quote }}
  no-labels: {{ include "g.run" "{items: [{metadata: {name: orbit-workloads, namespace: apps}}]}" | quote }}
  several: {{ include "g.run" "{items: [{metadata: {name: orbit-workloads, namespace: b, labels: {app.kubernetes.io/instance: orbital}}}, {metadata: {name: orbit-workloads, namespace: a, labels: {app.kubernetes.io/instance: orbital}}}]}" | quote }}
  empty: {{ include "g.run" "{}" | quote }}
