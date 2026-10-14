#!/usr/bin/env bash
# SC2034: CNI/WORKERS/NS are read by the sourced harness. SC1091: the harness is shellchecked on its own.
# shellcheck disable=SC1091,SC2034
# Environment proof (plan P3, ADR 0012 CNI matrix): the chart on a throwaway kind cluster with 1 control-plane + N
# workers (default 2) on the chosen CNI, so API-server egress, NetworkPolicy isolation and the evidence-log volume are
# exercised ACROSS nodes.     bash scripts/check-env-kind.sh kindnet | calico | cilium
#
# ORBITAL_KIND_WORKERS=<n>   worker nodes (default 2, minimum 2: E4 needs two distinct workers).
# ORBITAL_ENV_CONTINUE=1     evidence mode: if E2 fails, record it, run the scenarios that do not need API-server access
#                            (E4, E5, E7), then exit non-zero. Default: stop at the first failure.
#
# No real key and no real model provider: the Anthropic endpoint is an in-cluster wire stub (orbital-evals-stub,
# STUB_KIND=anthropic) and its API key is a random throwaway that is never printed.
#
# Safety: the shared harness (scripts/lib/kind-harness.sh, DD-G): own temp kubeconfig, explicit --kubeconfig and
# --context on every call, refuses a pre-existing cluster of that name, deletes it on every exit path, then asserts the
# user's current-context and kubeconfig checksum are unchanged. Cilium is installed from its pinned Helm chart (no
# cilium CLI); Calico from a commit-pinned, sha256-verified manifest.
#
# Scenarios (printed as `ok: <ID>`; observations as `observe:`):
#   E1 nodes Ready = 1 + WORKERS; the orchestrator is pinned to the first worker through the chart's nodeSelector
#   E2 API-server egress is detected (NetworkPolicy has the ClusterIP and every EndpointSlice IP as /32) and /health
#      reports apiServer ok from a worker (cross-node API traffic)
#   E3 a wrong CIDR is loud (/health unreachable); calico and cilium MUST enforce it, kindnet may print SKIPPED-ENFORCEMENT
#   E4 remediation on, executor pinned to the second worker: orchestrator -> executor and executor -> orchestrator
#      succeed across nodes; a pod in another namespace times out on both ports (SKIPPED-ENFORCEMENT on kindnet)
#   E5 the evidence log survives deleting the orchestrator pod (entries before are byte-identical after); the PV
#      nodeAffinity is recorded (observe:)
#   E6 observe: CNI name + version, Kubernetes version, ClusterIP-only result
#   E7 a namespace labelled pod-security.kubernetes.io/enforce=restricted admits both Deployments
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
# bash 3.2 runs the EXIT trap with the failing command's redirection still active, so keep the real stdout/stderr.
exec 3>&1 4>&2
. scripts/lib/kind-harness.sh

CNI=${1:-}
case "$CNI" in kindnet | calico | cilium) ;; *) echo "usage: $0 kindnet|calico|cilium" >&2; exit 2 ;; esac
WORKERS=${ORBITAL_KIND_WORKERS:-2}
case "$WORKERS" in "" | *[!0-9]*) echo "ORBITAL_KIND_WORKERS must be an integer >= 2 (got '$WORKERS')" >&2; exit 2 ;; esac
[ "$WORKERS" -ge 2 ] || { echo "ORBITAL_KIND_WORKERS must be >= 2 (got '$WORKERS')" >&2; exit 2; }

NAME=orbital-env-check
NS=orbital
PSA_NS=orbital-psa
TAG=env-check
STUB_URL="http://anthropic-stub.$NS.svc.cluster.local:8080"
CP=$NAME-control-plane
W1=$NAME-worker
W2=$NAME-worker2
ENFORCEMENT_SKIPPED=0
E2_FAILED=0

kh_init

diagnose() {
  echo "--- diagnostics (throwaway cluster only) ---"
  kc get nodes -o wide 2>&1 || true
  k get pods -o wide 2>&1 || true
  k logs deploy/orchestrator -c orchestrator --tail=40 2>&1 || true
  k logs deploy/orchestrator -c server --tail=20 2>&1 || true
  echo "--- NetworkPolicy orbital-orchestrator-egress (spec) ---"
  k get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec}' 2>&1 || true
  echo
  echo "--- default/kubernetes EndpointSlice addresses and ClusterIP ---"
  kc get endpointslice kubernetes -n default -o jsonpath='{.endpoints[*].addresses[*]}' 2>&1 || true
  echo
  kc get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}' 2>&1 || true
  echo
  if [ "$CNI" = "cilium" ]; then
    echo "--- cilium status ---"
    kc -n kube-system exec ds/cilium -c cilium-agent -- cilium status 2>&1 | head -40 || true
    kc -n kube-system get pods -l k8s-app=cilium -o wide 2>&1 || true
    echo "--- cilium-config: policy-cidr-match-mode (empty = default), enable-policy ---"
    kc -n kube-system get cm cilium-config -o jsonpath='policy-cidr-match-mode={.data.policy-cidr-match-mode} enable-policy={.data.enable-policy}' 2>&1 || true
    echo
    echo "--- control: a pod in a namespace WITHOUT a NetworkPolicy -> API server ClusterIP (HTTP status = reachable, ERR = blocked) ---"
    kc -n team-a run api-control --image="orbital-orchestrator-server:$TAG" --image-pull-policy=IfNotPresent --restart=Never \
      --env=NODE_TLS_REJECT_UNAUTHORIZED=0 --command -- node -e "fetch('https://$CIP/version',{signal:AbortSignal.timeout(8000)}).then(r=>console.log('HTTP '+r.status),e=>console.log('ERR '+(e.cause&&e.cause.code||e.message)))" 2>&1 || true
    sleep 15
    kc -n team-a logs api-control 2>&1 || true
    ocpod=$(kc -n kube-system get pod -l k8s-app=cilium --field-selector "spec.nodeName=$(pod_node orchestrator)" -o name 2>/dev/null | head -1)
    echo "--- cilium agent on the orchestrator's node ($ocpod): policy drops for 6 s (the orchestrator retries the API call) ---"
    kc -n kube-system exec "$ocpod" -c cilium-agent -- timeout 6 cilium-dbg monitor -t drop 2>&1 | head -30 || true
    echo "--- cilium identities (reserved:kube-apiserver?) ---"
    kc -n kube-system exec "$ocpod" -c cilium-agent -- cilium-dbg identity list 2>&1 | head -20 || true
  fi
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  if [ "$status" -ne 0 ]; then diagnose; fi
  kh_cleanup || [ "$status" -ne 0 ] || status=1
  docker rmi "orbital-orchestrator-server:$TAG" "orbital-evals-stub:$TAG" >/dev/null 2>&1
  exit "$status"
}
trap cleanup EXIT

# --- helpers (kc/k/h/contains/lacks/eq/until_ok come from the harness) ---
api() { k exec deploy/orchestrator -c server -- wget -qO- "http://127.0.0.1:3000$1"; }
health_has() { api /health | grep -qF -- "$1"; }
pod_node() { k get pod -l "app=$1" -o jsonpath='{.items[0].spec.nodeName}'; }
# status line of a GET made from inside <deploy>/<container> (node fetch; any HTTP status proves the TCP path, an error prints ERR)
fetch_from() { k exec "deploy/$1" -c "$2" -- node -e "fetch('$3',{signal:AbortSignal.timeout(8000)}).then(r=>console.log('HTTP '+r.status),e=>console.log('ERR '+(e.cause&&e.cause.code||e.message)))"; }
# probe <namespace> <pod> <url>: one-shot BusyBox wget from a pod in <namespace>, prints its output plus wget's exit code
probe() {
  local ns=$1 pod=$2 url=$3 phase="" i=0
  kc -n "$ns" run "$pod" --image="orbital-orchestrator-server:$TAG" --image-pull-policy=IfNotPresent --restart=Never \
    --command -- sh -c "wget -T 6 -qO- $url; echo wget-exit=\$?" >/dev/null
  while [ "$i" -lt 90 ]; do
    phase=$(kc -n "$ns" get pod "$pod" -o jsonpath='{.status.phase}' 2>/dev/null || true)
    case "$phase" in Succeeded | Failed) break ;; esac
    sleep 2
    i=$((i + 2))
  done
  kc -n "$ns" logs "$pod" 2>&1
}

# 1. images and cluster
docker build -t "orbital-orchestrator-server:$TAG" -f Dockerfile .
docker build -t "orbital-evals-stub:$TAG" -f evals/Dockerfile .
kh_create_cluster
# containerd can still be restarting right after the nodes report Ready: retry the image load.
for img in "orbital-orchestrator-server:$TAG" "orbital-evals-stub:$TAG"; do
  for _ in 1 2 3 4 5; do kind load docker-image "$img" --name "$NAME" && break; sleep 5; done
done

# 2. seed: namespaces, the model stub, its key
FAKE=$(openssl rand -hex 16)
SHA=$(printf %s "$FAKE" | shasum -a 256 | cut -d' ' -f1)
for ns in "$NS" intruder team-a; do kc create namespace "$ns" >/dev/null; done
kc -n team-a create deployment web --image="orbital-evals-stub:$TAG" -- sh -c 'sleep 3600' >/dev/null
k create secret generic my-key --from-literal=api-key="$FAKE" >/dev/null
kc apply -f - >/dev/null <<EOF
apiVersion: apps/v1
kind: Deployment
metadata: { name: anthropic-stub, namespace: $NS }
spec:
  replicas: 1
  selector: { matchLabels: { app: anthropic-stub } }
  template:
    metadata: { labels: { app: anthropic-stub } }
    spec:
      containers:
        - name: stub
          image: orbital-evals-stub:$TAG
          imagePullPolicy: IfNotPresent
          env:
            - { name: STUB_KIND, value: anthropic }
            - { name: PORT, value: "8080" }
            - { name: EXPECTED_KEY_SHA256, value: "$SHA" }
---
apiVersion: v1
kind: Service
metadata: { name: anthropic-stub, namespace: $NS }
spec:
  selector: { app: anthropic-stub }
  ports: [{ port: 8080, targetPort: 8080 }]
EOF
k wait --for=condition=Available deploy/anthropic-stub --timeout=120s >/dev/null
echo "ok: anthropic-stub available"

# Flags shared by every install/upgrade here. Every change is a fresh `helm upgrade --reset-values` of the same flags
# plus the change, so nothing stored by an earlier step leaks in. The orchestrator is always pinned to the first worker.
COMMON=(--set image.repository=orbital-orchestrator-server --set-string image.tag="$TAG"
  --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key --set models.byo.baseUrl="$STUB_URL"
  --set-json 'models.byo.networkPolicy.podSelector={"app":"anthropic-stub"}'
  --set-json "models.byo.networkPolicy.namespaceSelector={\"kubernetes.io/metadata.name\":\"$NS\"}"
  --set orchestrator.scheduleIntervalMs=60000 --set orchestrator.maxUsdPerDay=5
  --set-string "nodeSelector.kubernetes\\.io/hostname=$W1")
up() { h upgrade orbital charts/orbital -n "$NS" --reset-values "${COMMON[@]}" "$@" >/dev/null; k rollout status deploy/orchestrator --timeout=180s >/dev/null; }
h install orbital charts/orbital -n "$NS" "${COMMON[@]}" --wait --timeout 5m >/dev/null
k wait --for=condition=Available deploy/orchestrator --timeout=180s >/dev/null
echo "ok: default install on $CNI ($((WORKERS + 1)) nodes) is up"

# ---- E1 topology and scheduling
ready=$(kc get nodes --no-headers | awk '$2 == "Ready"' | wc -l | tr -d ' ')
eq "$ready" "$((WORKERS + 1))" E1-nodes-ready
eq "$(pod_node orchestrator)" "$W1" E1-orchestrator-on-worker
eq "$(k get deploy orchestrator -o jsonpath='{.spec.template.spec.nodeSelector}')" '{"kubernetes.io/hostname":"'"$W1"'"}' E1-nodeSelector-rendered
echo "ok: E1"

# ---- E2 API-server egress detected and working from a worker (the API server is on another node)
EP=$(kc get endpointslice kubernetes -n default -o jsonpath='{.endpoints[*].addresses[*]}')
CIP=$(kc get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}')
cidrs=$(k get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec.egress[*].to[*].ipBlock.cidr}')
contains "$cidrs" "$CIP/32" E2-clusterip
for ip in $EP; do contains "$cidrs" "$ip/32" "E2-endpoint-$ip"; done
contains "$(k get deploy orchestrator -o jsonpath='{.spec.template.spec.containers[0].env}')" 'ORBITAL_API_SERVER_CIDRS' E2-env
apiserver_node_ip=$(kc get node "$CP" -o jsonpath='{.status.addresses[?(@.type=="InternalIP")].address}')
echo "observe: control-plane node IP $apiserver_node_ip; EndpointSlice $EP; ClusterIP $CIP; orchestrator on $(pod_node orchestrator)"
[ "$(pod_node orchestrator)" != "$CP" ] || { echo "FAIL E2: the orchestrator is on the control-plane node, so the API traffic is not cross-node"; exit 1; }
if until_ok 120 E2-health health_has '"state":"ok"'; then
  echo "ok: E2"
elif [ "${ORBITAL_ENV_CONTINUE:-0}" = 1 ]; then
  # Evidence mode: record the E2 failure and run the scenarios that do not need API-server access, so one run shows what
  # else works on this CNI. E3 (wrong CIDR) and the API-dependent restores are skipped; the run still exits non-zero.
  E2_FAILED=1
  echo "FAILED: E2 (/health apiServer never reached ok on $CNI; ORBITAL_ENV_CONTINUE=1, continuing with E4-E5-E7)"
  echo "observe: API-server egress: NetworkPolicy allows $cidrs but the pod cannot reach the API server on $CNI"
  diagnose
else
  echo "FAIL E2: /health apiServer never reached ok on $CNI (see diagnostics: this is the ADR 0012 / OD-5 evidence)"
  exit 1
fi

# ---- E2b Cilium: the CiliumNetworkPolicy (auto-enabled by cilium.io/v2) is what lets the pod reach the API server.
# With it switched off the ipBlock rules alone are not enough on Cilium (ADR 0012 amendment): the original failure.
CILIUM_OFF=()
if [ "$CNI" = "cilium" ]; then
  CILIUM_OFF=(--set network.apiServer.ciliumEntities=false)
  if [ "$E2_FAILED" != 1 ]; then
    eq "$(k get ciliumnetworkpolicy orbital-apiserver-egress -o jsonpath='{.spec.egress[0].toEntities[0]}')" kube-apiserver E2b-cnp-rendered-by-capability
    up "${CILIUM_OFF[@]}"
    # Removing a policy does not cut connections that are already established (the pod keeps its API client sockets
    # open), and this upgrade changes nothing in the pod spec: restart so every API connection is new and evaluated.
    k rollout restart deploy/orchestrator >/dev/null
    k rollout status deploy/orchestrator --timeout=180s >/dev/null
    until_ok 120 E2b-unreachable-without-cnp health_has '"state":"unreachable"' || { echo "FAIL E2b: Cilium reached the API server with ciliumEntities=false, so the CiliumNetworkPolicy is not what fixes E2"; exit 1; }
    up
    # (the policy is back, but a pod that already reported unreachable re-checks on a slow cadence: restart it)
    k rollout restart deploy/orchestrator >/dev/null
    k rollout status deploy/orchestrator --timeout=180s >/dev/null
    until_ok 120 E2b-restored health_has '"state":"ok"'
    echo "ok: E2b"
  fi
fi

# ---- E6 (part 1) observations
case "$CNI" in
  calico) echo "observe: CNI calico $CALICO_VERSION (commit $CALICO_COMMIT)" ;;
  cilium) echo "observe: CNI cilium chart $CILIUM_CHART_VERSION, agent image $(kc -n kube-system get ds cilium -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/@sha256:.*//')" ;;
  kindnet) echo "observe: CNI kindnet, image $(kc -n kube-system get ds kindnet -o jsonpath='{.spec.template.spec.containers[0].image}')" ;;
esac
echo "observe: Kubernetes $(kc get node "$CP" -o jsonpath='{.status.nodeInfo.kubeletVersion}') (kind node image $(docker inspect -f '{{.Config.Image}}' "$CP" | sed 's/@sha256:.*//'))"

# ---- E3 a wrong CIDR is loud (needs an enforcing CNI to bite)
if [ "$E2_FAILED" = 1 ]; then
  echo "SKIPPED: E3 (E2 failed: the API server is already unreachable, so a wrong CIDR proves nothing)"
else
  # (on Cilium the CiliumNetworkPolicy would let the pod through whatever the CIDR says, so it is off for this negative)
  up ${CILIUM_OFF[@]+"${CILIUM_OFF[@]}"} --set 'network.apiServer.cidrs={192.0.2.1/32}'
  if until_ok 120 E3-unreachable health_has '"state":"unreachable"'; then
    contains "$(api /health)" 'network.apiServer.cidrs' E3-hint
    echo "ok: E3"
  else
    case "$CNI" in
      calico | cilium) echo "FAIL E3: $CNI did not enforce the wrong CIDR (apiServer never reported unreachable)"; exit 1 ;;
    esac
    ENFORCEMENT_SKIPPED=1
    echo "SKIPPED-ENFORCEMENT: E3 ($CNI did not enforce NetworkPolicy)"
  fi
  up
  until_ok 120 E3-restored health_has '"state":"ok"'
  echo "ok: E3-restored"
fi

# ---- E4 remediation across nodes + NetworkPolicy ingress isolation
up --set remediation.enabled=true --set-string "remediation.nodeSelector.kubernetes\\.io/hostname=$W2"
k wait --for=condition=Available deploy/remediation-executor --timeout=180s >/dev/null
eq "$(pod_node remediation-executor)" "$W2" E4-executor-on-worker2
eq "$(pod_node orchestrator)" "$W1" E4-orchestrator-on-worker1
if [ "$E2_FAILED" != 1 ]; then until_ok 120 E4-health health_has '"state":"ok"'; fi
eq "$(fetch_from orchestrator orchestrator "http://orbital-remediation-internal:8090/")" 'HTTP 404' E4-orchestrator-reaches-executor-cross-node
audit=$(fetch_from remediation-executor remediation-executor "http://orbital-orchestrator-internal:9091/")
case "$audit" in HTTP\ *) echo "ok: E4-executor-reaches-orchestrator-audit-callback-cross-node ($audit)" ;; *) echo "FAIL E4: executor -> orchestrator audit port: $audit"; exit 1 ;; esac
EXEC_IP=$(k get svc orbital-remediation-internal -o jsonpath='{.spec.clusterIP}')
ORCH_IP=$(k get svc orbital-orchestrator-internal -o jsonpath='{.spec.clusterIP}')
SERVER_IP=$(k get svc orbital-server -o jsonpath='{.spec.clusterIP}')
denied_exec=$(probe intruder intruder-exec "http://$EXEC_IP:8090/")
denied_orch=$(probe intruder intruder-orch "http://$ORCH_IP:9091/")
if grep -qF 'timed out' <<<"$denied_exec" && grep -qF 'timed out' <<<"$denied_orch"; then
  echo "ok: E4-intruder-times-out-on-executor-port-8090"
  echo "ok: E4-intruder-times-out-on-orchestrator-audit-port-9091"
else
  case "$CNI" in
    calico | cilium) echo "FAIL E4: $CNI let a pod in another namespace through (executor: $denied_exec | orchestrator: $denied_orch)"; exit 1 ;;
  esac
  ENFORCEMENT_SKIPPED=1
  echo "SKIPPED-ENFORCEMENT: E4 ($CNI did not enforce NetworkPolicy ingress isolation)"
fi
# the server port stays closed to other namespaces too (ingress: [] unless an Ingress is configured)
denied_server=$(probe intruder intruder-server "http://$SERVER_IP/health")
if grep -qF 'timed out' <<<"$denied_server"; then
  echo "ok: E4-intruder-times-out-on-server-port-80"
else
  case "$CNI" in
    calico | cilium) echo "FAIL E4: $CNI let a pod in another namespace reach orbital-server: $denied_server"; exit 1 ;;
  esac
  ENFORCEMENT_SKIPPED=1
  echo "SKIPPED-ENFORCEMENT: E4-server ($CNI did not enforce NetworkPolicy ingress isolation)"
fi
echo "ok: E4"

# ---- E5 the evidence log survives deleting the orchestrator pod
log_lines() { k exec deploy/orchestrator -c orchestrator -- sh -c 'wc -l < /data/evidence.jsonl' | tr -d ' '; }
have_log() { [ "$(log_lines)" -ge 1 ]; }
until_ok 300 E5-evidence-log-has-entries have_log
before=$(log_lines)
digest_first() { k exec deploy/orchestrator -c orchestrator -- sh -c "head -n $1 /data/evidence.jsonl | sha256sum" | cut -d' ' -f1; }
before_sum=$(digest_first "$before")
pvc=orbital-evidence-log
pv=$(k get pvc "$pvc" -o jsonpath='{.spec.volumeName}')
echo "observe: evidence PV $pv storageClass=$(kc get pv "$pv" -o jsonpath='{.spec.storageClassName}') nodeAffinity=$(kc get pv "$pv" -o jsonpath='{.spec.nodeAffinity.required.nodeSelectorTerms[*].matchExpressions[*].values}') (pod on $(pod_node orchestrator))"
k delete pod -l app=orchestrator --wait=true >/dev/null
k rollout status deploy/orchestrator --timeout=180s >/dev/null
k wait --for=condition=Available deploy/orchestrator --timeout=180s >/dev/null
eq "$(pod_node orchestrator)" "$W1" E5-rescheduled-on-worker1
after=$(log_lines)
[ "$after" -ge "$before" ] || { echo "FAIL E5: the evidence log shrank ($before -> $after lines)"; exit 1; }
eq "$(digest_first "$before")" "$before_sum" E5-existing-entries-byte-identical
echo "ok: E5 (entries before=$before, after=$after)"

# ---- E6 (part 2) ClusterIP-only is an observation, never a failure
if [ "$E2_FAILED" = 1 ]; then
  echo "SKIPPED: E6 ClusterIP-only observation (E2 failed)"
else
  up --set remediation.enabled=false --set "network.apiServer.cidrs={$CIP/32}"
  state=timeout
  for _ in $(seq 1 25); do
    body=$(api /health 2>/dev/null || true)
    if grep -qF '"state":"ok"' <<<"$body" && ! grep -qF '"apiServer":{"state":"pending"' <<<"$body"; then state=ok; break; fi
    if grep -qF '"apiServer":{"state":"unreachable"' <<<"$body"; then state=unreachable; break; fi
    sleep 3
  done
  echo "observe: $CNI clusterIP-only => $state"
  up
  until_ok 120 E6-restored health_has '"state":"ok"'
  echo "ok: E6"
fi

# ---- E7 Pod Security restricted: both Deployments are admitted and become Available
kc create namespace "$PSA_NS" >/dev/null
kc label namespace "$PSA_NS" pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/enforce-version=latest >/dev/null
kc -n "$PSA_NS" create secret generic my-key --from-literal=api-key="$FAKE" >/dev/null
h install psa charts/orbital -n "$PSA_NS" "${COMMON[@]}" --set remediation.enabled=true --set namespace.watch="$PSA_NS" \
  --set-string "remediation.nodeSelector.kubernetes\\.io/hostname=$W2" >/dev/null
kc -n "$PSA_NS" wait --for=condition=Available deploy/orchestrator deploy/remediation-executor --timeout=240s >/dev/null
eq "$(kc get namespace "$PSA_NS" -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')" restricted E7-namespace-enforces-restricted
echo "ok: E7"

if [ "$E2_FAILED" = 1 ]; then
  echo "check-env-kind[$CNI]: FAILED E2 (API-server egress); the other scenarios that ran passed"
  exit 1
fi
if [ "$ENFORCEMENT_SKIPPED" = "1" ]; then
  echo "check-env-kind[$CNI]: all scenarios passed (SKIPPED-ENFORCEMENT)"
else
  echo "check-env-kind[$CNI]: all scenarios passed"
fi
