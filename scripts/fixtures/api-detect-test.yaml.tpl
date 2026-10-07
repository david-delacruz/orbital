{{- /*
Throwaway template copied into a copy of the chart by scripts/check-chart-render.sh (api-detect-objects). It renders
orbital.apiServerFromObjects, the pure half of the API-server auto-detection, from fixture objects shaped like the
API server's answers for Service default/kubernetes, its EndpointSlice and its Endpoints. `lookup` itself cannot be
faked offline. Never shipped with the chart.
*/ -}}
{{- define "t.run" -}}
{{- $in := fromYaml . -}}
{{- include "orbital.apiServerFromObjects" (dict "svc" $in.svc "slice" $in.slice "eps" $in.eps) -}}
{{- end -}}
apiVersion: v1
kind: ConfigMap
metadata: { name: api-detect-test }
data:
  basic: {{ include "t.run" "{svc: {spec: {clusterIPs: [10.96.0.1], clusterIP: 10.96.0.1}}, slice: {endpoints: [{addresses: [172.18.0.2]}], ports: [{port: 6443}]}}" | quote }}
  extra-port: {{ include "t.run" "{svc: {spec: {clusterIP: 10.43.0.1}}, slice: {endpoints: [{addresses: [198.51.100.148]}, {addresses: [198.51.100.149]}], ports: [{port: 6443}, {port: 16443}]}}" | quote }}
  endpoints-fallback: {{ include "t.run" "{svc: {spec: {clusterIP: 10.96.0.1}}, eps: {subsets: [{addresses: [{ip: 192.168.49.2}], ports: [{port: 8443}]}]}}" | quote }}
  dual-stack: {{ include "t.run" "{svc: {spec: {clusterIPs: [10.96.0.1, 'fd00::1']}}, slice: {endpoints: [{addresses: [172.18.0.2, 'fd00:aa::2']}], ports: [{port: 6443}]}}" | quote }}
  dedup-sorted: {{ include "t.run" "{svc: {spec: {clusterIPs: [10.96.0.1]}}, slice: {endpoints: [{addresses: [10.96.0.1, 172.18.0.3, 172.18.0.2]}]}}" | quote }}
  nothing: {{ include "t.run" "{}" | quote }}
  junk-ignored: {{ include "t.run" "{svc: {spec: {clusterIP: None}}, slice: {endpoints: [{addresses: ['not an ip; rm', 172.18.0.2]}]}}" | quote }}
